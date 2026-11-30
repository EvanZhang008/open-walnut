/**
 * A plugin's one "Runs on" row (src/core/plugins/runs-on-view.ts), state by state, in the words of
 * the design page the user picked (option A, 2026-11-29): the machines are the page's fake ones,
 * cloud-box (Linux, where Walnut runs), Home Mac (macOS, where Walnut ran before it moved) and
 * home-pc (Windows).
 */
import { describe, expect, it } from 'vitest'
import { runsOnView, type RunsOnHost, type RunsOnInput } from '../../../src/core/plugins/runs-on-view.js'

const cloudBox: RunsOnHost = { key: '__local__', label: 'cloud-box', local: true, os: 'linux', tags: ['linux', 'cloud'], unknown: [], connected: true }
const homeMac: RunsOnHost = { key: 'home-mac', label: 'Home Mac', local: false, os: 'macos', tags: ['macos', 'local'], unknown: [], connected: true }
const homePc: RunsOnHost = { key: 'home-pc', label: 'home-pc', local: false, os: 'windows', tags: ['windows'], unknown: [], connected: true }

const calendar = { id: 'calendar', name: 'Calendar', requires: ['macos'], hasBackend: true, hasJobs: false }
const imap = { id: 'mail-imap', name: 'IMAP Mail', requires: [], hasBackend: true, hasJobs: false }

function input(over: Partial<RunsOnInput> = {}): RunsOnInput {
  return {
    plugin: calendar, chosen: null, hosts: [cloudBox, homeMac, homePc], formerLeader: 'home-mac',
    experimentOn: true, movesBackend: true, refusal: null,
    placedOn: 'home-mac', automaticOn: 'home-mac', liveThere: true, reportStands: true, heldBy: null, runsHereNow: false,
    ...over,
  }
}

const option = (v: ReturnType<typeof runsOnView>, key: string) => v.options.find((o) => o.key === key)!

describe('the Runs on row', () => {
  it('1b: Automatic places Calendar on Home Mac, where Walnut ran before it moved', () => {
    const v = runsOnView(input())
    expect(v.state).toBe('automatic')
    expect(v.button).toEqual({ label: 'Home Mac (automatic)', disabled: false })
    expect(v.help).toEqual({ text: 'Needs macOS, which cloud-box lacks. Runs on Home Mac, where Walnut ran before it moved.', tone: null })
    expect(v.elsewhere).toBe(true)
    expect(v.runsOnLabel).toBe('Home Mac')
    expect(v.away).toBeNull()
    expect(v.needs).toBeNull()
    expect(v.placedElsewhere).toBe(true)
  })

  it('1c: the menu says why Walnut\'s own machine has no row, and how to keep the plugin off Home Mac, naming no choice it lacks', () => {
    expect(runsOnView(input()).menuNote).toBe('cloud-box is not listed: it lacks macOS. To keep Calendar off Home Mac, turn it off.')
    // Remote Hosts' own name for it reads as a sentence's subject and inside one.
    const thisComputer = { ...cloudBox, label: 'This computer' }
    const named = runsOnView(input({ hosts: [thisComputer, homeMac, homePc] }))
    expect(named.menuNote).toBe('This computer is not listed: it lacks macOS. To keep Calendar off Home Mac, turn it off.')
    expect(named.help.text).toBe('Needs macOS, which this computer lacks. Runs on Home Mac, where Walnut ran before it moved.')
    // A plugin this machine can run: Automatic is here, so no such line.
    expect(runsOnView(input({ plugin: imap, placedOn: null, automaticOn: null })).menuNote).toBeNull()
  })

  it('1c: the menu: Automatic in use, Home Mac to pin it there, home-pc greyed with its reason and no dot', () => {
    const v = runsOnView(input())
    expect(v.options).toEqual([
      { key: '', name: 'Automatic', detail: 'In use: Home Mac, because cloud-box lacks macOS', enabled: true, picked: true, dot: null },
      { key: 'home-mac', name: 'Home Mac', detail: 'macOS. Keeps Calendar here if Walnut moves', enabled: true, picked: false, dot: 'on' },
      { key: 'home-pc', name: 'home-pc', detail: 'Windows: needs macOS', enabled: false, picked: false, dot: null },
    ])
  })

  it('1c: a machine that has not said its system yet says so', () => {
    const silent = { ...homePc, os: null, tags: [], unknown: ['system'] }
    expect(option(runsOnView(input({ hosts: [cloudBox, homeMac, silent] })), 'home-pc').detail).toBe('Has not said yet whether it has macOS')
  })

  it('1c: a system the user declared for a machine not probed yet counts as said', () => {
    const declared = { ...homePc, os: null, tags: ['windows'], unknown: ['system', 'ios'] }
    expect(option(runsOnView(input({ hosts: [cloudBox, homeMac, declared] })), 'home-pc').detail).toBe('Windows: needs macOS')
  })

  it('1d: a plugin that needs nothing follows Walnut; IMAP Mail cannot be placed in this version, so the others are greyed with why', () => {
    const v = runsOnView(input({ plugin: imap, refusal: 'Its writes to your accounts cannot run on another machine yet', placedOn: null, automaticOn: null }))
    expect(v.state).toBe('automatic')
    expect(v.button.label).toBe('cloud-box (automatic)')
    expect(v.help.text).toBe('Runs where Walnut runs, now cloud-box, and moves with it.')
    expect(option(v, '').detail).toBe('In use: cloud-box, where Walnut runs')
    expect(option(v, 'home-mac')).toMatchObject({ enabled: false, dot: null, detail: 'macOS: IMAP Mail runs only where Walnut runs in this version' })
    expect(option(v, 'home-pc')).toMatchObject({ enabled: false, detail: 'Windows: IMAP Mail runs only where Walnut runs in this version' })
  })

  it('1d: a plugin that needs nothing can be placed on any machine, the one that led before or not (the design page\'s IMAP Mail)', () => {
    const v = runsOnView(input({ plugin: imap, placedOn: null, automaticOn: null }))
    expect(option(v, 'home-mac')).toMatchObject({ enabled: true, detail: 'macOS. Keeps IMAP Mail here if Walnut moves', dot: 'on' })
    expect(option(v, 'home-pc')).toMatchObject({ enabled: true, detail: 'Windows. Keeps IMAP Mail here if Walnut moves', dot: 'on' })
  })

  it('1d: a plugin that cannot sign in on a machine of its own is offered the machine that led before only', () => {
    const jira = { ...imap, id: 'jira', name: 'Jira' }
    const v = runsOnView(input({ plugin: jira, placedOn: null, automaticOn: null, ownRefusal: 'jira keeps its sign-in (auth.token) in its settings' }))
    expect(option(v, 'home-mac')).toMatchObject({ enabled: true, detail: 'macOS. Keeps Jira here if Walnut moves' })
    expect(option(v, 'home-pc')).toMatchObject({ enabled: false, detail: 'Windows: Jira cannot run there: jira keeps its sign-in (auth.token) in its settings' })
  })

  it('1e: nothing places it yet and Home Mac can run it: choose it, in the warning tone', () => {
    // A plugin whose choice moves only its jobs: any machine that has what it needs can take them.
    const v = runsOnView(input({ plugin: { ...calendar, id: 'mac-notes', name: 'Mac Notes', hasJobs: true }, movesBackend: false, formerLeader: null, placedOn: null, automaticOn: null }))
    expect(v.state).toBe('choose')
    expect(v.button).toEqual({ label: 'Choose a machine', disabled: false })
    expect(v.help).toEqual({ text: 'Needs macOS, which cloud-box lacks. Only Home Mac has it: choose it to run there.', tone: 'warning' })
    expect(v.needs).toBe('Needs a Mac: choose Home Mac under Runs on first.')
    expect(option(v, 'home-mac').enabled).toBe(true)
  })

  it('1e while Automatic places nothing yet (the runner has not placed it): the machine that led before is offered, never claimed', () => {
    const v = runsOnView(input({ placedOn: null, automaticOn: null }))
    expect(v.state).toBe('choose')
    expect(v.help.text).toBe('Needs macOS, which cloud-box lacks. Only Home Mac has it: choose it to run there.')
    expect(option(v, '').detail).toBe('In use: nowhere yet, as cloud-box lacks macOS')
  })

  it('1e for Calendar where Walnut never ran on a Mac: Home Mac has macOS and can be picked, never chosen by Automatic (the design page)', () => {
    const v = runsOnView(input({ formerLeader: null, placedOn: null, automaticOn: null }))
    expect(v.state).toBe('choose')
    expect(v.button).toEqual({ label: 'Choose a machine', disabled: false })
    expect(v.help).toEqual({ text: 'Needs macOS, which cloud-box lacks. Only Home Mac has it: choose it to run there.', tone: 'warning' })
    expect(option(v, 'home-mac')).toMatchObject({ enabled: true, detail: 'macOS. Keeps Calendar here if Walnut moves', dot: 'on' })
    expect(option(v, 'home-pc')).toMatchObject({ enabled: false, detail: 'Windows: needs macOS', dot: null })
  })

  it('1f picked on a machine that never led: its sign-in there is its own, said once on the row and for the plugin\'s Accounts row', () => {
    const v = runsOnView(input({ formerLeader: null, chosen: 'home-mac', placedOn: 'home-mac', placedOwn: true }))
    expect(v.state).toBe('chosen')
    expect(v.help.text).toBe('Runs on Home Mac, as you chose. It stays there if Walnut moves. Sign in on Home Mac.')
    expect(v.signIn).toMatchObject({ host: 'home-mac', label: 'Home Mac', words: 'Sign in on Home Mac' })
    expect(v.signIn!.more).toBe('Calendar signs in on Home Mac with that machine\'s own sign-in, which starts empty: nothing is copied there. If it moves back here, it uses this machine\'s own sign-in.')
    // On the machine that led before the sign-in is its handed-over one: no such line.
    expect(runsOnView(input({ chosen: 'home-mac' })).signIn).toBeUndefined()
    // With the experiment off no row says it, and the view has no such key at all.
    expect('signIn' in runsOnView(input({ experimentOn: false, chosen: 'home-mac', placedOwn: true }))).toBe(false)
  })

  it('a plugin whose sends nothing counts says it stops on one machine before it starts on the other, in one clause', () => {
    const acme = { ...imap, id: 'acme-relay', name: 'Acme Relay' }
    const v = runsOnView(input({ plugin: acme, strict: true, placedOn: null, automaticOn: null }))
    expect(option(v, 'home-pc').detail).toBe('Windows. Keeps Acme Relay here if Walnut moves. Stops on its machine first')
    expect(runsOnView(input({ plugin: acme, strict: true, chosen: 'home-pc', formerLeader: null, placedOn: 'home-pc', placedOwn: true, hosts: [cloudBox, homeMac, homePc] })).help.text)
      .toBe('Runs on home-pc, as you chose. It stays there if Walnut moves. Sign in on home-pc. It stops on one machine before it starts on the other. Set any password or key it needs on home-pc: none is sent there.')
  })

  it('Walnut\'s own machine that has not said its system: the row and Automatic say the same', () => {
    const quiet = { ...cloudBox, os: null, tags: ['cloud'], unknown: ['system'] }
    const v = runsOnView(input({ hosts: [quiet, homeMac, homePc], placedOn: null, automaticOn: null }))
    expect(v.help.text).toBe('Needs macOS, which cloud-box has not said it has. Only Home Mac has it: choose it to run there.')
    expect(option(v, '').detail).toBe('In use: nowhere yet, as cloud-box has not said it has macOS')
  })

  it('1f: chosen: the name alone, and it stays there if Walnut moves', () => {
    const v = runsOnView(input({ chosen: 'home-mac' }))
    expect(v.state).toBe('chosen')
    expect(v.button.label).toBe('Home Mac')
    expect(v.help).toEqual({ text: 'Runs on Home Mac, as you chose. It stays there if Walnut moves.', tone: null })
    expect(option(v, 'home-mac')).toMatchObject({ picked: true, enabled: true, detail: 'In use: macOS. Stays here if Walnut moves' })
    expect(option(v, '')).toMatchObject({ picked: false, enabled: true, detail: 'Uses Home Mac, because cloud-box lacks macOS' })
  })

  it('1g: no machine has macOS: the key rests and the line says what to do', () => {
    const v = runsOnView(input({ hosts: [cloudBox, homePc], formerLeader: null, placedOn: null, automaticOn: null }))
    expect(v.state).toBe('none')
    expect(v.button).toEqual({ label: 'Choose a machine', disabled: true })
    expect(v.help).toEqual({ text: 'Needs macOS, and no machine Walnut knows has it. Add a Mac in Settings > Remote Hosts.', tone: 'warning' })
    expect(v.needs).toBe('Needs a Mac: add one in Settings > Remote Hosts first.')
  })

  it('1g with a machine that has not said its system: the key stays open, so the menu can say which', () => {
    const silent = { ...homePc, os: null, tags: [], unknown: ['*'] }
    expect(runsOnView(input({ hosts: [cloudBox, silent], formerLeader: null, placedOn: null, automaticOn: null })).button.disabled).toBe(false)
  })

  it('a choice that lacks what it needs: set there, choose another', () => {
    const v = runsOnView(input({ chosen: 'home-pc', placedOn: null }))
    expect(v.state).toBe('misfit')
    expect(v.button.label).toBe('home-pc')
    expect(v.help).toEqual({ text: 'Set to run on home-pc, which lacks macOS: choose another machine.', tone: 'warning' })
    expect(option(v, 'home-pc')).toMatchObject({ picked: true, enabled: false })
  })

  it('2d: away: the line says Home Mac is not answering, once, and the writes that need it know why', () => {
    const v = runsOnView(input({ liveThere: false, reportStands: false }))
    expect(v.button.label).toBe('Home Mac (automatic)')
    expect(v.help.text).toBe('Home Mac is not answering.')
    expect(v.away).toEqual({ host: 'home-mac', label: 'Home Mac', words: 'Home Mac is not answering.', needs: 'Needs Home Mac, which is not answering', settingsSave: false })
    // Automatic is picked, and says it waits for Home Mac rather than that Home Mac is in use.
    expect(option(v, '')).toMatchObject({ picked: true, detail: 'Uses Home Mac once it answers, because cloud-box lacks macOS' })
    expect(v.facts).toEqual({ picked: 'home-mac', runsNow: null, readable: false, there: 'away' })
  })

  it('away while this server keeps Calendar running but lacks macOS: still away, the three facts kept apart (2026-11-30 review, blocker 1)', () => {
    // The leader runs it meanwhile (backend-runner.ts), but a Linux machine reads no macOS calendar.
    const v = runsOnView(input({ liveThere: false, reportStands: false, runsHereNow: true }))
    expect(v.help.text).toBe('Home Mac is not answering.')
    expect(v.away).toEqual({ host: 'home-mac', label: 'Home Mac', words: 'Home Mac is not answering.', needs: 'Needs Home Mac, which is not answering', settingsSave: true })
    expect(v.facts).toEqual({ picked: 'home-mac', runsNow: '__local__', readable: false, there: 'away' })
    expect(option(v, '').detail).toBe('Uses Home Mac once it answers, because cloud-box lacks macOS')
    // Picked on Home Mac by hand: no "In use" on it while it does not run it.
    const chosen = runsOnView(input({ chosen: 'home-mac', liveThere: false, reportStands: false, runsHereNow: true }))
    expect(option(chosen, 'home-mac').detail).toBe('macOS. Stays here if Walnut moves')
    expect(chosen.away?.words).toBe('Home Mac is not answering.')
    // Answers but does not run it yet: it waits for Home Mac to start it.
    const starting = runsOnView(input({ liveThere: false, reportStands: true, runsHereNow: true }))
    expect(starting.facts.there).toBe('starting')
    expect(option(starting, '').detail).toBe('Uses Home Mac once it runs Calendar, because cloud-box lacks macOS')
    // Back: it runs there, and every view reads it so.
    const back = runsOnView(input({ runsHereNow: false }))
    expect(back.away).toBeNull()
    expect(back.facts).toEqual({ picked: 'home-mac', runsNow: 'home-mac', readable: true, there: 'running' })
    expect(option(back, '').detail).toBe('In use: Home Mac, because cloud-box lacks macOS')
  })

  it('away while this server runs it meanwhile: nothing rests, and the line says it runs here for now', () => {
    const jira = { ...imap, id: 'jira', name: 'Jira' }
    const v = runsOnView(input({ plugin: jira, chosen: 'home-mac', automaticOn: null, liveThere: false, reportStands: false, runsHereNow: true }))
    expect(v.away).toBeNull()
    expect(v.help.text).toBe('Home Mac is not answering, so Jira runs here for now.')
    expect(v.placedElsewhere).toBe(true)
    expect(v.facts).toEqual({ picked: 'home-mac', runsNow: '__local__', readable: true, there: 'away' })
  })

  it('a second Mac that never led can be picked too, as Home Mac that led before can', () => {
    const studio = { ...homeMac, key: 'studio', label: 'Studio Mac' }
    const v = runsOnView(input({ hosts: [cloudBox, homeMac, studio, homePc] }))
    expect(option(v, 'studio')).toMatchObject({ enabled: true, detail: 'macOS. Keeps Calendar here if Walnut moves', dot: 'on' })
  })

  it('away while it answers but does not run it: its own reason', () => {
    const v = runsOnView(input({ liveThere: false, reportStands: true, notLiveWhy: 'its handed-over home has no settings for it.' }))
    expect(v.away?.words).toBe('Home Mac does not run it: its handed-over home has no settings for it.')
  })

  it('the hold of a plugin Automatic would bring back here: the line says it stays there until, and the key is named by what it does', () => {
    const v = runsOnView(input({ plugin: { ...imap, id: 'jira', name: 'Jira' }, chosen: 'home-mac', heldBy: 'home-mac', automaticOn: null }))
    expect(v.hold).toEqual({
      host: 'home-mac', label: 'Home Mac',
      words: 'Its sign-in changed on Home Mac, so Jira stays there until you use this machine\'s own sign-in.',
      action: 'Use this machine\'s sign-in',
      actionTitle: 'Runs Jira on cloud-box again with this machine\'s own sign-in, older than the one on Home Mac. Nothing is copied; if it no longer works, Jira asks you to sign in.',
    })
    expect(v.help).toEqual({ text: v.hold!.words, tone: 'warning' })
    expect(option(v, '')).toMatchObject({ enabled: false, detail: 'Use this machine\'s sign-in first: its sign-in changed on Home Mac' })
  })

  it('the hold of a plugin that needs what this machine lacks: it stays on Home Mac either way, so no key, only why', () => {
    const v = runsOnView(input({ chosen: 'home-mac', heldBy: 'home-mac' }))
    expect(v.hold?.words).toBe('Its sign-in changed on Home Mac, and Calendar stays there: cloud-box lacks macOS.')
    expect(v.hold?.action).toBeNull()
    // Automatic keeps it on Home Mac, so the write takes it (plugin-jobs-routes.ts backendPlacement).
    expect(option(v, '')).toMatchObject({ enabled: true, detail: 'Uses Home Mac, because cloud-box lacks macOS' })
  })

  it('every help line stays one short line (standard: 120 characters)', () => {
    const lines = [input(), input({ placedOn: null, automaticOn: null }), input({ formerLeader: null, placedOn: null, automaticOn: null }), input({ chosen: 'home-mac' }),
      input({ hosts: [cloudBox, homePc], formerLeader: null, placedOn: null, automaticOn: null }), input({ liveThere: false, reportStands: false }), input({ heldBy: 'home-mac' })]
      .map((i) => runsOnView(i).help.text)
    for (const line of lines) expect(line.length, line).toBeLessThanOrEqual(120)
  })

  // An installed plugin must never end up running nowhere: a machine whose replica says it does not hold
  // the plugin's code is greyed with why, and a pick that still cannot run says it runs here and why.
  describe('an installed plugin whose code a machine does not hold', () => {
    const acme = { ...imap, id: 'acme-relay', name: 'Acme Relay' }
    const base = (over: Partial<RunsOnInput> = {}) => input({ plugin: acme, strict: true, formerLeader: null, placedOn: null, automaticOn: null, ...over })

    it('greys that machine in the menu with the reason, and leaves the others and an unknown one pickable', () => {
      const v = runsOnView(base({ codeMissing: ['home-mac'] }))
      expect(option(v, 'home-mac')).toMatchObject({ enabled: false, detail: 'macOS: Its code is not on Home Mac' })
      expect(option(v, 'home-pc').enabled).toBe(true)
      // An older replica that did not say is not listed: pick accepted as today.
      expect(option(runsOnView(base()), 'home-mac').enabled).toBe(true)
    })

    it('without the experiment, or for a plugin with no backend to place, nothing is greyed', () => {
      expect(option(runsOnView(base({ codeMissing: ['home-mac'], experimentOn: false })), 'home-mac').detail).not.toMatch(/code is not on/)
    })

    it('a pick already made on a machine whose code is gone says so and asks for another machine', () => {
      const v = runsOnView(base({ chosen: 'home-mac', codeMissing: ['home-mac'] }))
      expect(v.help.text).toBe('Set to run on Home Mac, but its code is not on Home Mac: choose another machine.')
    })

    it('picked on a machine that cannot run it, it runs here: the row says why and how to try again, in one short line', () => {
      for (const why of ['Its code is not on Home Mac', 'Home Mac did not answer for 2 minutes', 'Home Mac could not load it: syntax error']) {
        const v = runsOnView(base({ chosen: 'home-mac', placedOn: 'home-mac', liveThere: false, reportStands: true, runsHereNow: true, fellBack: { host: 'home-mac', why } }))
        expect(v.help.text).toBe(`Set to run on Home Mac, but it runs here: ${why}. Pick it again to try Home Mac once more.`)
        expect(v.help.tone).toBe('warning')
        expect(v.away).toBeNull()
      }
    })
  })

  // Review 2026-11-30: the words are true in every state.
  describe('words true in every state (review findings 8, 10, 11, 12, 16)', () => {
    const acme = { ...imap, id: 'acme-relay', name: 'Acme Relay' }
    const own = (over: Partial<RunsOnInput> = {}) => runsOnView(input({ formerLeader: null, chosen: 'home-pc', placedOn: 'home-pc', placedOwn: true, ...over }))

    it('"Sign in on H" only while H runs it and has no sign-in', () => {
      expect(own({ liveThere: false }).signIn).toBeUndefined()
      expect(own({ liveThere: true })).toMatchObject({ signIn: { host: 'home-pc', words: 'Sign in on home-pc' } })
      expect(own({ liveThere: true, ownSignedIn: true }).signIn).toBeUndefined()
      expect(own({ liveThere: false }).help.text).not.toContain('Sign in')
    })

    it('"starts empty" is said only with the sign-in line, that is before the first sign-in', () => {
      expect(own({ liveThere: true }).signIn!.more).toContain('starts empty')
      expect(JSON.stringify(own({ liveThere: true, ownSignedIn: true }))).not.toContain('starts empty')
    })

    it('an installed plugin is refused on every machine that kept a handed-over home, not only the newest', () => {
      const refusal = 'it is a plugin you installed: its code could write into the home that machine kept'
      const v = runsOnView(input({ plugin: acme, strict: true, formerLeader: 'home-mac', homeKeepers: ['home-mac', 'home-pc'], placedOn: null, automaticOn: null, refusal, ownRefusal: null }))
      expect(option(v, 'home-mac').enabled).toBe(false)
      expect(option(v, 'home-pc')).toMatchObject({ enabled: false })
      // A machine that never led stays pickable; the reader without the list (an older route) keeps the old rule.
      const never = { ...homePc, key: 'dev-box', label: 'Dev box' }
      expect(option(runsOnView(input({ plugin: acme, strict: true, hosts: [cloudBox, homeMac, homePc, never], homeKeepers: ['home-mac', 'home-pc'], refusal, ownRefusal: null, placedOn: null, automaticOn: null })), 'dev-box').enabled).toBe(true)
    })

    it('a plugin that cannot sign in on a machine of its own says why there, not the version\'s words', () => {
      const v = runsOnView(input({ plugin: { ...imap, id: 'jira', name: 'Jira' }, placedOn: null, automaticOn: null, ownRefusal: 'jira keeps its sign-in (auth.token) in its settings.' }))
      expect(option(v, 'home-pc').detail).toBe('Windows: Jira cannot run there: jira keeps its sign-in (auth.token) in its settings')
      expect(option(v, 'home-mac').detail).not.toContain('cannot run there')
    })

    it('a fallback is said to run here only when it does, else once the other machine confirms its stop', () => {
      const fell = { host: 'home-mac', why: 'Home Mac did not answer for 2 minutes' }
      const mid = { chosen: 'home-mac', placedOn: 'home-mac', liveThere: false, reportStands: true, fellBack: fell }
      expect(runsOnView(input({ ...mid, runsHereNow: true })).help.text).toMatch(/but it runs here: /)
      const waiting = runsOnView(input({ plugin: acme, strict: true, ...mid, runsHereNow: false })).help.text
      expect(waiting).toContain('but it runs here once Home Mac confirms it stopped there: Home Mac did not answer for 2 minutes')
    })

    it('an installed plugin on a machine that never led says its passwords are set there and none is sent', () => {
      const v = runsOnView(input({ plugin: acme, strict: true, formerLeader: null, chosen: 'home-pc', placedOn: 'home-pc', placedOwn: true, liveThere: true, ownSignedIn: true, hosts: [cloudBox, homeMac, homePc] }))
      expect(v.help.text).toContain('Set any password or key it needs on home-pc: none is sent there.')
      expect(own({ liveThere: true }).help.text).not.toContain('none is sent there')
    })
  })

  it('a plugin with no backend and no jobs has no row', () => {
    expect(runsOnView(input({ plugin: { ...imap, hasBackend: false } })).applies).toBe(false)
  })
})
