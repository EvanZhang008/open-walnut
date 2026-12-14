/**
 * The + menu's Pure leader row (web/src/components/sessions/pure-leader-choice.ts; experiment
 * pure_leader): offered for the same tasks the server's switch can hold for (src/core/org/pure-leader.ts
 * isPureLeader), Auto, On and Off with what each does, and a pick writes pure_leader through the task store.
 */
import { afterEach, describe, it, expect, vi } from 'vitest'
vi.mock('@/api/client', () => ({ apiPatch: vi.fn(async () => ({})) }))
import { apiPatch } from '@/api/client'
import { PURE_LEADER_AUTO_SUBTASKS, autoLeadsOf, pureLeaderChoice, pureLeaderDraftOffered, pureLeaderOffered, pureLeaderSettingOf, pureLeaderValue, setTaskPureLeader } from '../../web/src/components/sessions/pure-leader-choice.js'
import { PURE_LEADER_AUTO_SUBTASKS as SERVER_AUTO, _setOpenParentsForTesting } from '../../src/core/org/leads-others.js'
import { isPureLeader } from '../../src/core/org/pure-leader.js'
import { _resetPureLeaderForTesting, setPureLeaderSwitch } from '../../src/core/org/pure-leader-switch.js'

afterEach(() => { _resetPureLeaderForTesting(); _setOpenParentsForTesting([]); vi.mocked(apiPatch).mockClear() })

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

  it('says its value and what each pick does: Auto reads On or Off from the count, a draft just Auto', () => {
    const picks: string[] = []
    const auto = pureLeaderChoice('auto', true, (v) => picks.push(v))
    expect(auto).toMatchObject({ id: 'pure-leader', label: 'Pure leader', valueLabel: 'Auto · On' })
    expect(auto.options.map((o) => [o.id, o.picked])).toEqual([['auto', true], ['on', false], ['off', false]])
    expect(auto.options[0].hint).toContain('3 or more subtasks, one still open (now on)')
    expect(auto.options[1].hint).toContain('Walnut reminds it, never stops it')
    expect(pureLeaderChoice('auto', false, () => {}).valueLabel).toBe('Auto · Off')
    expect(pureLeaderChoice('auto', null, () => {}).valueLabel).toBe('Auto')
    expect(pureLeaderChoice('on', false, () => {}).valueLabel).toBe('On')
    expect(pureLeaderChoice('off', true, () => {}).valueLabel).toBe('Off')
    auto.onPick('on'); auto.onPick('off'); auto.onPick('auto')
    expect(picks).toEqual(['on', 'off', 'auto'])
  })

  it('a draft offers it for a New task and a New session on a plain task, never a fork, an ask, a plain chat or an org lead', () => {
    const base = { fork: false, walnut: false, plainChat: false, orgLead: false, bound: false }
    expect(pureLeaderDraftOffered(base, null)).toBe(true)
    for (const k of ['fork', 'walnut', 'plainChat', 'orgLead'] as const) expect(pureLeaderDraftOffered({ ...base, [k]: true }, null), k).toBe(false)
    expect(pureLeaderDraftOffered({ ...base, bound: true }, { project: 'Orchard' } as never)).toBe(true)
    expect(pureLeaderDraftOffered({ ...base, bound: true }, { org_role: 'lead' } as never)).toBe(false)
    expect(pureLeaderDraftOffered({ ...base, bound: true }, null)).toBe(false)
  })

  it('reads the stored setting, and Auto leads with the server\'s rule: 3 or more direct subtasks, one open', () => {
    setPureLeaderSwitch(true)
    expect([true, false, undefined].map((pure_leader) => pureLeaderSettingOf({ pure_leader }))).toEqual(['on', 'off', 'auto'])
    const kid = (parent_task_id: string | undefined, phase: string) => ({ parent_task_id, phase, title: 'Count east' })
    const rev = (parent_task_id: string, phase: string) => ({ parent_task_id, phase, title: 'Review: send hold of a card' })
    const cases: Array<[string, Array<{ parent_task_id?: string; phase: string; title: string }>]> = [
      ['two open', [kid('t1', 'TODO'), kid('t1', 'IN_PROGRESS')]],
      ['three open', [kid('t1', 'TODO'), kid('t1', 'TODO'), kid('t1', 'TODO')]],
      ['two done, one open', [kid('t1', 'COMPLETE'), kid('t1', 'COMPLETE'), kid('t1', 'TODO')]],
      ['three done', [kid('t1', 'COMPLETE'), kid('t1', 'COMPLETE'), kid('t1', 'COMPLETE')]],
      ['others\' and loose rows', [kid('t1', 'TODO'), kid('t1', 'TODO'), kid('t2', 'TODO'), kid(undefined, 'TODO')]],
      // 2026-12-14: a coding task's reviews are its own work checked, never workers it leads.
      ['twelve reviews done, one open', [...Array.from({ length: 12 }, () => rev('t1', 'COMPLETE')), rev('t1', 'IN_PROGRESS'), kid('t1', 'COMPLETE')]],
      ['three reviews open', [rev('t1', 'TODO'), rev('t1', 'TODO'), rev('t1', 'TODO')]],
      ['two workers and a review', [kid('t1', 'TODO'), kid('t1', 'TODO'), rev('t1', 'TODO')]],
      ['three workers and reviews', [kid('t1', 'COMPLETE'), kid('t1', 'TODO'), kid('t1', 'COMPLETE'), rev('t1', 'TODO')]],
    ]
    for (const [name, rows] of cases) {
      _setOpenParentsForTesting(rows)
      expect(autoLeadsOf(rows as never, 't1'), name).toBe(isPureLeader({ id: 't1' }))
    }
    expect(cases.map(([name, rows]) => [name, autoLeadsOf(rows as never, 't1')])).toEqual([
      ['two open', false], ['three open', true], ['two done, one open', true], ['three done', false], ['others\' and loose rows', false],
      ['twelve reviews done, one open', false], ['three reviews open', false], ['two workers and a review', false], ['three workers and reviews', true],
    ])
    expect(autoLeadsOf(cases[1][1] as never, null)).toBe(false)
    expect(PURE_LEADER_AUTO_SUBTASKS).toBe(SERVER_AUTO)
  })

  it('writes through the task store when it holds the row, else PATCH: On true, Off false, Auto null', async () => {
    const update = vi.fn(async () => true)
    const store = { has: () => true, update } as never
    expect(await setTaskPureLeader('t1', 'on', store)).toBe(true)
    expect(update).toHaveBeenCalledWith('t1', { pure_leader: true })
    expect(await setTaskPureLeader('t1', 'off', { has: () => false, update } as never)).toBe(true)
    expect(apiPatch).toHaveBeenCalledWith('/api/tasks/t1', { pure_leader: false })
    await setTaskPureLeader('t1', 'auto', { has: () => false, update } as never)
    expect(apiPatch).toHaveBeenCalledWith('/api/tasks/t1', { pure_leader: null })
    expect(['on', 'off', 'auto'].map((v) => pureLeaderValue(v as never))).toEqual([true, false, null])
  })
})
