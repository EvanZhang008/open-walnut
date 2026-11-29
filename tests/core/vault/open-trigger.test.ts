/**
 * passwords:open (core/vault/open-trigger.ts): the one way a task waits for the person's unlock.
 * It fires once per open, again after the next unlock, never while locked, and a failure to read
 * the state is an error, never a fire (2026-11-28: a hand-written watcher read a timeout as an
 * unlock and woke a task into a locked vault).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { getTriggerTemplate, listTriggerTemplates, removeTriggerTemplatesForTesting, templateOriginRefusal } from '../../../src/core/routines/trigger-templates.js'
import { PASSWORDS_OPEN_TEMPLATE, registerPasswordsOpenTemplate } from '../../../src/core/vault/open-trigger.js'

let open = false
let gen = 0
const input = { state: null, lastFireAt: null, now: new Date().toISOString() }

afterEach(() => { removeTriggerTemplatesForTesting(); open = false; gen = 0 })

function template() {
  registerPasswordsOpenTemplate({ openForAgents: async () => open, openGen: () => gen })
  const t = getTriggerTemplate(PASSWORDS_OPEN_TEMPLATE)
  if (!t) throw new Error('not registered')
  return t
}

describe('passwords:open', () => {
  it('quiet while locked; one item per open, a new one after the next unlock', async () => {
    const t = template()
    expect(await t.check({}, input)).toEqual({ fire: false })
    open = true
    const first = await t.check({}, input)
    expect(first.fire).toBe(true)
    const again = await t.check({}, input)
    expect(again.items![0].id).toBe(first.items![0].id) // the trigger's dedup keeps one fire per open
    open = false; gen = 1
    expect((await t.check({}, input)).fire).toBe(false)
    open = true
    expect((await t.check({}, input)).items![0].id).not.toBe(first.items![0].id)
  })

  it('a second registration (another server in the same process) replaces the first, never throws', () => {
    template()
    expect(() => template()).not.toThrow()
    expect(listTriggerTemplates().filter((x) => x.id === PASSWORDS_OPEN_TEMPLATE)).toHaveLength(1)
  })

  it('a state it cannot read is a check error, never a fire', async () => {
    registerPasswordsOpenTemplate({ openForAgents: async () => { throw new Error('server slow') }, openGen: () => 0 })
    await expect(getTriggerTemplate(PASSWORDS_OPEN_TEMPLATE)!.check({}, input)).rejects.toThrow('server slow')
  })

  it('is listed for agents and may be armed from a session on another host', async () => {
    const t = template()
    expect(listTriggerTemplates().map((x) => x.id)).toContain(PASSWORDS_OPEN_TEMPLATE)
    expect(templateOriginRefusal(t, 'host:devbox')).toBeNull()
    const prepared = await t.prepare({})
    expect(prepared.prompt).toMatch(/fill-login/)
  })
})
