/**
 * A plugin's "Runs on" row and its hold words while plugins on other machines are turned off (the experiment
 * `plugin_backend_on_host` off) and a machine is still picked from when it was on. With it off the backend runs here
 * whatever is picked, so no line may say the pick could work by choosing again, no other machine is offered, a handover
 * still waiting says its stage, and a sign-in hold never says the plugin runs on that machine. Fake machines only:
 * cloud-box (Linux, where Walnut runs), Home Mac (macOS), home-pc (Linux).
 */
import { describe, expect, it } from 'vitest'
import { runsOnView, OTHER_MACHINES_SWITCH, type RunsOnHost, type RunsOnInput } from '../../../src/core/plugins/runs-on-view.js'
import { wroteSecretHoldWords } from '../../../src/core/plugins/backend-placement.js'

const cloudBox: RunsOnHost = { key: '__local__', label: 'cloud-box', local: true, os: 'linux', tags: ['linux'], unknown: [], connected: true }
const homeMac: RunsOnHost = { key: 'home-mac', label: 'Home Mac', local: false, os: 'macos', tags: ['macos'], unknown: [], connected: true }
const homePc: RunsOnHost = { key: 'home-pc', label: 'home-pc', local: false, os: 'linux', tags: ['linux'], unknown: [], connected: true }
const calendar = { id: 'calendar', name: 'Calendar', requires: ['macos'], hasBackend: true, hasJobs: false }
const imap = { id: 'mail-imap', name: 'IMAP Mail', requires: [], hasBackend: true, hasJobs: false }

function off(over: Partial<RunsOnInput> = {}): RunsOnInput {
  return {
    plugin: imap, chosen: 'home-pc', hosts: [cloudBox, homeMac, homePc], formerLeader: null, experimentOn: false, movesBackend: true,
    refusal: null, placedOn: null, automaticOn: null, liveThere: false, reportStands: false, heldBy: null, runsHereNow: true, ...over,
  }
}

describe('Runs on with plugins on other machines turned off', () => {
  it('a machine still picked: it runs here, and the line says the switch is off, never "cannot run there: choose another machine"', () => {
    const v = runsOnView(off())
    expect(v.help).toEqual({ text: 'Set to run on home-pc, but plugins on other machines are turned off: runs here on cloud-box.', tone: 'warning' })
    expect(v.details).toBe(`Turn on ${OTHER_MACHINES_SWITCH} to run IMAP Mail on another machine.`)
    expect(v.facts).toMatchObject({ picked: 'home-pc', runsNow: '__local__', readable: true })
    expect(v.options.find((o) => o.key === 'home-pc')).toMatchObject({ enabled: false, picked: true, detail: 'Linux: Picked, but plugins on other machines are turned off' })
    // Automatic is the way back, and says where it runs.
    expect(v.options[0]).toMatchObject({ key: '', enabled: true, detail: 'Moves with Walnut, now cloud-box' })
  })

  it('a plugin that needs what this machine lacks: it runs here and cannot do its work, and nothing can be picked', () => {
    const picked = runsOnView(off({ plugin: calendar, chosen: 'home-mac' }))
    expect(picked.help.text).toBe('Set to run on Home Mac, but plugins on other machines are turned off, and cloud-box lacks macOS.')
    expect(picked.needs).toBe(`Needs a Mac: turn on ${OTHER_MACHINES_SWITCH} first.`)
    const none = runsOnView(off({ plugin: calendar, chosen: null }))
    expect(none.state).toBe('none')
    expect(none.help.text).toBe('Needs macOS, which cloud-box lacks, and plugins on other machines are turned off.')
    expect(none.button.disabled).toBe(true)
    expect(none.options[0]!.detail).toBe('Runs here on cloud-box, which lacks macOS')
  })

  it('a handover back here still waiting for the machine that ran it: its stage, also with that machine still picked', () => {
    const v = runsOnView(off({ strict: true, runsHereNow: false, handover: { stage: 'confirming', waitingOn: ['home-pc'], silent: false } }))
    expect(v.help).toEqual({ text: 'Waiting for home-pc to confirm it stopped. It starts here on cloud-box next: nothing to do.', tone: null })
  })

  it('a sign-in hold: never "stays there" (nothing runs it on that machine with the switch off)', () => {
    const v = runsOnView(off({ heldBy: 'home-pc', runsHereNow: false }))
    expect(v.hold?.words).toBe('Its sign-in changed on home-pc, and plugins on other machines are turned off: IMAP Mail runs nowhere now.')
    expect(v.hold?.action).toBe('Use this machine\'s sign-in')
    // On with the plugin picked elsewhere: neither machine runs it.
    expect(runsOnView(off({ experimentOn: true, heldBy: 'home-pc', chosen: 'home-mac', placedOn: 'home-mac', runsHereNow: false })).hold?.words)
      .toBe('Its sign-in changed on home-pc, so IMAP Mail runs neither here nor on home-pc now.')
    // The plugin's own status line (the loader's reason) says the same.
    expect(wroteSecretHoldWords('home-pc', false)).toMatch(/^Its sign-in changed on home-pc while it ran there, and the new one is only on home-pc, so it runs neither here nor on home-pc now\./)
    expect(wroteSecretHoldWords('home-pc')).toMatch(/so it runs there and not here\./)
  })

  // The class: with the switch off, no line of the row offers a pick of another machine as a way to move it.
  it('no state of the row with the switch off offers another machine, or says to choose one', () => {
    const inputs: RunsOnInput[] = []
    for (const plugin of [imap, calendar]) {
      for (const chosen of [null, 'home-mac', 'home-pc', 'gone-host']) {
        for (const heldBy of [null, 'home-pc']) {
          for (const handover of [undefined, { stage: 'confirming' as const, waitingOn: ['home-pc'], silent: true }]) {
            inputs.push(off({ plugin, chosen, heldBy, handover, strict: !!handover }))
          }
        }
      }
    }
    for (const input of inputs) {
      const v = runsOnView(input)
      const words = [v.help.text, v.needs ?? '', v.details ?? '', v.menuNote ?? ''].join(' ')
      expect(words, JSON.stringify(input)).not.toMatch(/choose (another|it|one|which)|cannot run there/i)
      for (const o of v.options.filter((o) => o.key !== '')) expect(o.enabled, `${o.name} in ${JSON.stringify(input)}`).toBe(false)
    }
  })

  it('every line stays one short line (standard: 120 characters)', () => {
    const lines = [off(), off({ plugin: calendar, chosen: 'home-mac' }), off({ plugin: calendar, chosen: null }), off({ heldBy: 'home-pc' }),
      off({ experimentOn: true, heldBy: 'home-pc', chosen: 'home-mac', placedOn: 'home-mac' })].map((i) => runsOnView(i).help.text)
    for (const line of lines) expect(line.length, line).toBeLessThanOrEqual(120)
  })
})

describe('Runs on while a machine it waits for has not said it asks first', () => {
  it('starting there: no time is promised, and the details say why it is not run here', () => {
    const v = runsOnView(off({
      plugin: { id: 'acme', name: 'Acme Relay', requires: [], hasBackend: true, hasJobs: false }, experimentOn: true, strict: true,
      placedOn: 'home-pc', reportStands: false, runsHereNow: false, waitHeld: 'unasked',
    }))
    expect(v.help.text).toBe('Starting on home-pc: it has not answered yet. It is not run here until home-pc answers.')
    expect(v.help.text.length).toBeLessThanOrEqual(120)
    expect(v.details).toContain('Walnut on home-pc may be an older one, which starts Acme Relay again by itself when it comes back, so Walnut waits for its answer. If home-pc is gone for good, remove it or turn it off in Settings > Remote Hosts, with any other row of that machine.')
  })

  it('coming back here while it waits for such a machine: never "nothing to do", and the details say how to end the wait', () => {
    const v = runsOnView(off({
      plugin: { id: 'acme', name: 'Acme Relay', requires: [], hasBackend: true, hasJobs: false }, experimentOn: true, strict: true, chosen: null,
      runsHereNow: false, handover: { stage: 'confirming', waitingOn: ['home-pc'], silent: false, unasked: ['home-pc'] },
    }))
    expect(v.help.text).toBe('Waiting for home-pc to confirm it stopped. It starts here on cloud-box next.')
    expect(v.details).toContain('If home-pc is gone for good, remove it or turn it off in Settings > Remote Hosts, with any other row of that machine.')
  })
})
