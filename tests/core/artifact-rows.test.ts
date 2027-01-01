import { describe, expect, it } from 'vitest'
import { artifactRows, type ArtifactTask } from '../../src/core/artifact-rows.js'
import { keepEnds } from '../../src/core/link-record.js'
import { artifactsAfter, artifactsJoined } from '../../src/core/org/thread-message-fields.js'
import type { ChangeSnapshot } from '../../src/core/changes/model.js'

const cr = (n: number) => `https://reviews.example.dev/reviews/CR-${n}`
const snap = (state: 'open' | 'merged', title: string): ChangeSnapshot => ({ url: 'x', label: 'x', provider: 'test', title, review: { state }, checkedAt: '2026-01-02T00:00:00.000Z' } as unknown as ChangeSnapshot)
const task = (id: string, more: Partial<ArtifactTask>): ArtifactTask => ({ id, title: `Task ${id}`, ...more })

describe('artifact rows', () => {
  it('names the first maker on record for a task that pushed a later revision too', () => {
    const rec = (at: string) => ({ link_record: [{ target: cr(4), key: 'cr', how: 'made' as const, at }] })
    const later = task('b', rec('2026-01-03T00:00:00.000Z'))
    const first = { id: 'a', title: 'Task a', at: '2026-01-01T00:00:00.000Z' }
    expect(artifactRows([later], [], () => first)[0]).toMatchObject({ how: 'made', by: { id: 'a' } })
  })

  it('drops the last status of a change that is moving again', () => {
    const closed = [{ target: cr(1), key: 'cr', how: 'made' as const, end: { tone: 'closed', text: 'Closed' } }] as never
    expect(keepEnds(closed, new Set([cr(1)]), { [cr(1)]: snap('open', 'Again') })[0]).not.toHaveProperty('end')
  })

  it('keeps the links of both threads as one joins the other, the user\'s own first past the cap', () => {
    const his = { kind: 'link' as const, ref: 'https://docs.example.dev/a', by: 'user' as const }
    expect(artifactsJoined([{ kind: 'link', ref: 'https://docs.example.dev/A' }], [his, { kind: 'file', ref: '/work/b.md' }])).toEqual([{ kind: 'link', ref: 'https://docs.example.dev/A', by: 'user' }, { kind: 'file', ref: '/work/b.md' }])
    const full = Array.from({ length: 100 }, (_, i) => ({ kind: 'link' as const, ref: `https://docs.example.dev/${i}` }))
    expect(artifactsJoined(full.slice(0, 15), full.slice(15, 30))).toHaveLength(30)
    const joined = artifactsJoined(full, [his])
    expect([joined.length, joined[0]]).toEqual([100, his])
  })

  it('keeps a link the user put on a thread through an agent\'s whole list, until it is taken off by name', () => {
    const his = { kind: 'link' as const, ref: 'https://docs.example.dev/a', by: 'user' as const }
    const hers = { kind: 'link' as const, ref: 'https://docs.example.dev/b' }
    expect(artifactsAfter([his, hers], { by: 'agent', artifacts: [] } as never)).toEqual([his])
    expect(artifactsAfter([his], { by: 'agent', artifact: { remove: his.ref } } as never)).toEqual([])
    expect(artifactsAfter([his], { by: 'agent', artifact: { add: hers } } as never)).toEqual([his, hers])
  })

  it('puts a moving review first, then a ticket, then a finished review, then a document', () => {
    const rows = artifactRows([task('a', {
      tags: ['plan:/work/plan.md', `cr:${cr(1)}`, 'ticket:https://tickets.example.dev/browse/BED-1', `cr:${cr(2)}`],
      change_status: { [cr(1)]: snap('merged', 'Old'), [cr(2)]: snap('open', 'New') },
    })])
    expect(rows.map((r) => [r.name, r.status?.text])).toEqual([['CR-2', 'In review'], ['BED-1', undefined], ['CR-1', 'Merged'], ['Work plan', undefined]])
  })

  it('says nobody made a link no record names, and says who once one does', () => {
    const tags = [`cr:${cr(3)}`]
    expect(artifactRows([task('a', { tags })])[0]).toMatchObject({ how: 'linked', who: 'unknown' })
    const made = task('b', { link_record: [{ target: cr(3), key: 'cr', how: 'made', at: '2026-01-01T00:00:00.000Z' }] })
    const rows = artifactRows([task('a', { tags }), made])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ how: 'made', by: { id: 'b' }, task: 'a' })
    expect(rows[0]!.who).toBeUndefined()
  })

  it('keeps the last status of a finished change as its tag goes, and none of one still moving', () => {
    const record = [{ target: cr(1), key: 'cr', how: 'made' as const }, { target: cr(2), key: 'cr', how: 'made' as const }]
    const out = keepEnds(record, new Set([cr(1), cr(2)]), { [cr(1)]: snap('merged', 'Old'), [cr(2)]: snap('open', 'New') })
    expect(out[0]).toMatchObject({ end: { text: 'Merged' }, title: 'Old' })
    expect(out[1]).toEqual(record[1])
    expect(artifactRows([task('a', { link_record: out })]).map((r) => r.status?.text)).toEqual([undefined, 'Merged'])
  })
})
