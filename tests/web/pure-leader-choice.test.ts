/**
 * The + menu's Pure leader row (web/src/components/sessions/pure-leader-choice.ts; experiment
 * pure_leader): offered for the same tasks the server's switch can hold for (src/core/org/pure-leader.ts
 * isPureLeader), Off and On with what each does, and a pick writes pure_leader through the task store.
 */
import { afterEach, describe, it, expect, vi } from 'vitest'
vi.mock('@/api/client', () => ({ apiPatch: vi.fn(async () => ({})) }))
import { apiPatch } from '@/api/client'
import { pureLeaderChoice, pureLeaderOffered, setTaskPureLeader } from '../../web/src/components/sessions/pure-leader-choice.js'
import { isPureLeader } from '../../src/core/org/pure-leader.js'
import { _resetPureLeaderForTesting, setPureLeaderSwitch } from '../../src/core/org/pure-leader-switch.js'

afterEach(() => { _resetPureLeaderForTesting(); vi.mocked(apiPatch).mockClear() })

describe('the Pure leader row', () => {
  it('is offered exactly where the server lets the switch hold', () => {
    setPureLeaderSwitch(true)
    for (const org_role of [undefined, 'main', 'lead', 'router'] as const) for (const walnut_agent of [undefined, true])
      for (const project of ['Orchard', 'Ask Walnut', undefined]) {
        const task = { org_role, walnut_agent, project, pure_leader: true } as never
        expect(pureLeaderOffered(task), JSON.stringify({ org_role, walnut_agent, project })).toBe(isPureLeader(task))
      }
    expect(pureLeaderOffered(null)).toBe(false)
  })

  it('says its value and what each pick does; a pick hands back on or off', () => {
    const picks: boolean[] = []
    const off = pureLeaderChoice(false, (on) => picks.push(on))
    expect(off).toMatchObject({ id: 'pure-leader', label: 'Pure leader', valueLabel: 'Off' })
    expect(off.options.map((o) => [o.id, o.picked])).toEqual([['off', true], ['on', false]])
    expect(off.options[1].hint).toContain('Walnut reminds it, never stops it')
    expect(pureLeaderChoice(true, () => {}).valueLabel).toBe('On')
    off.onPick('on'); off.onPick('off')
    expect(picks).toEqual([true, false])
  })

  it('writes through the task store when it holds the row, else PATCH; off clears the field', async () => {
    const update = vi.fn(async () => true)
    const store = { has: () => true, update } as never
    expect(await setTaskPureLeader('t1', true, store)).toBe(true)
    expect(update).toHaveBeenCalledWith('t1', { pure_leader: true })
    expect(await setTaskPureLeader('t1', false, { has: () => false, update } as never)).toBe(true)
    expect(apiPatch).toHaveBeenCalledWith('/api/tasks/t1', { pure_leader: null })
  })
})
