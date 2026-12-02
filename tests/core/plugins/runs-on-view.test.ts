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
    expect(option(v, 'home-mac')).toMatchObject({ enabled: true, detail: "macOS. Keeps IMAP Mail here if Walnut moves. Topics can't send or receive email through Mail while it runs there", dot: 'on' })
    expect(option(v, 'home-pc')).toMatchObject({ enabled: true, detail: "Windows. Keeps IMAP Mail here if Walnut moves. Topics can't send or receive email through Mail while it runs there", dot: 'on' })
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

  it('1f picked on a machine that never led: Calendar on a Mac names the System Settings step once, in its Accounts area; the row only says whose sign-in', () => {
    const v = runsOnView(input({ formerLeader: null, chosen: 'home-mac', placedOn: 'home-mac', placedOwn: true }))
    expect(v.state).toBe('chosen')
    expect(v.help.text).toBe('Runs on Home Mac, as you chose, and stays there if Walnut moves. Uses Home Mac\'s own sign-in.')
    expect(v.signIn).toMatchObject({ host: 'home-mac', label: 'Home Mac', words: 'On Home Mac, open System Settings > Internet Accounts, select or add your account, then turn on Calendars' })
    expect(v.signIn!.more).toBe('Calendar uses Home Mac\'s own sign-in: nothing is copied there. If it moves back here, it uses this machine\'s own sign-in.')
    // The two areas never say the same sentence.
    expect(v.help.text).not.toContain(v.signIn!.words)
    // On the machine that led before the sign-in is its handed-over one: no such line.
    expect(runsOnView(input({ chosen: 'home-mac' })).signIn).toBeUndefined()
    // With the experiment off no row says it, and the view has no such key at all.
    expect('signIn' in runsOnView(input({ experimentOn: false, chosen: 'home-mac', placedOwn: true }))).toBe(false)
  })

  it('a plugin whose sends nothing counts: the menu line says where it stops and starts, and the row keeps the handover words for Details', () => {
    const acme = { ...imap, id: 'acme-relay', name: 'Acme Relay' }
    const v = runsOnView(input({ plugin: acme, strict: true, placedOn: null, automaticOn: null }))
    expect(option(v, 'home-pc').detail).toBe('Windows. Keeps Acme Relay here if Walnut moves. Stops where it runs now, then starts on home-pc')
    const own = runsOnView(input({ plugin: acme, strict: true, chosen: 'home-pc', formerLeader: null, placedOn: 'home-pc', placedOwn: true, liveThere: true, hosts: [cloudBox, homeMac, homePc] }))
    // An installed plugin's sign-in step is not known to Walnut: only whose it is, and no handover sentence on the row.
    expect(own.help.text).toBe('Runs on home-pc, as you chose, and stays there if Walnut moves. Uses home-pc\'s own sign-in.')
    expect(own.details).toContain('stops where it runs now before it starts on home-pc')
  })

  it('a built-in plugin never says it stops on one machine before it starts on the other', () => {
    const v = runsOnView(input({ plugin: imap, strict: false, chosen: 'home-pc', formerLeader: null, placedOn: 'home-pc', placedOwn: true, liveThere: true, hosts: [cloudBox, homeMac, homePc] }))
    expect(JSON.stringify(v)).not.toContain('before it starts')
    expect(JSON.stringify(v)).not.toContain('none is sent there')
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
    expect(v.help).toEqual({ text: 'Runs on Home Mac, as you chose, and stays there if Walnut moves.', tone: null })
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

  // A leader with no leader switch hands every plugin over strictly, so a built-in plugin goes only to a machine whose Walnut stops it at its lease.
  describe('a built-in plugin on a machine whose Walnut does not stop it at its lease', () => {
    const mail = { ...imap, id: 'mail-relay', name: 'Mail Relay' }
    const base = (over: Partial<RunsOnInput> = {}) => input({ plugin: mail, strict: true, formerLeader: null, placedOn: null, automaticOn: null, ...over })

    it('greys that machine in the menu with the reason and leaves the others pickable', () => {
      const v = runsOnView(base({ leaseMissing: ['home-mac'] }))
      expect(option(v, 'home-mac')).toMatchObject({ enabled: false, detail: 'macOS: Update Walnut on Home Mac first: this version cannot hand a plugin over safely' })
      expect(option(v, 'home-pc').enabled).toBe(true)
      expect(option(runsOnView(base()), 'home-mac').enabled).toBe(true)
    })

    it('without the experiment nothing is greyed, and a pick already made says to update there', () => {
      expect(option(runsOnView(base({ leaseMissing: ['home-mac'], experimentOn: false })), 'home-mac').detail).not.toMatch(/Update Walnut/)
      expect(runsOnView(base({ chosen: 'home-mac', leaseMissing: ['home-mac'] })).help.text).toBe('Set to run on Home Mac, but Walnut on Home Mac is too old to hand it over safely: update Walnut there: choose another machine.')
    })

    it('R3-S1: a pick of a machine with no report standing says it keeps running here until that machine reports, and does not tell the person to choose another', () => {
      const v = runsOnView(base({ chosen: 'home-mac', leaseUnreported: ['home-mac'] }))
      expect(v.help.text).toBe('Set to run on Home Mac, but Walnut on Home Mac has not reported yet, so Mail Relay keeps running here until it does.')
      expect(v.help.text).not.toMatch(/choose another/)
      // Nothing is greyed for it: the pick is allowed, it only waits.
      expect(option(runsOnView(base({ leaseUnreported: ['home-mac'] })), 'home-mac').enabled).toBe(true)
    })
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

    // Sol round 2: a fallback says what it does now and the one thing to do; the specific reason is in Details; a retry is a real key.
    const fell = (kind: 'code' | 'load' | 'silent', over: Partial<RunsOnInput> = {}) => runsOnView(base({
      chosen: 'home-mac', placedOn: 'home-mac', liveThere: false, reportStands: true, runsHereNow: true,
      fellBack: { host: 'home-mac', kind, why: kind === 'code' ? 'Its code is not on Home Mac' : kind === 'load' ? 'Home Mac could not load it: syntax error' : 'Home Mac did not answer for 3 minutes', ...(kind === 'load' ? { detail: 'syntax error' } : {}) }, ...over,
    }))

    it('code missing on the machine: runs here, installs there or picks another, and has no retry key', () => {
      const v = fell('code')
      expect(v.help).toEqual({ text: 'Runs here on cloud-box: its code is not on Home Mac. Install it there, or choose another machine.', tone: 'warning' })
      expect(v.retry).toBeUndefined()
      // The line already says everything there is to say: no Details key for it.
      expect(v.details).toBeNull()
      expect(v.away).toBeNull()
    })

    it('could not load: runs here, the key is "Try Home Mac again", the specific reason is in Details', () => {
      const v = fell('load')
      expect(v.help).toEqual({ text: 'Runs here on cloud-box: Home Mac could not load it.', tone: 'warning' })
      expect(v.retry).toMatchObject({ host: 'home-mac', label: 'Home Mac', action: 'Try Home Mac again' })
      expect(v.details).toContain('Home Mac said: syntax error.')
    })

    it('did not answer: runs here, the key is "Try Home Mac again", Details says how long Walnut waited', () => {
      const v = fell('silent')
      expect(v.help.text).toBe('Runs here on cloud-box: Home Mac did not answer for 3 minutes.')
      expect(v.retry!.action).toBe('Try Home Mac again')
      expect(v.details).toContain('Walnut waits 3 minutes for a machine that does not answer, then runs Acme Relay here. Try again once Home Mac is back.')
    })

    it('Install it there is a link to the steps for installing a plugin in Walnut on that machine, only where the code is missing', () => {
      expect(fell('code').helpLink).toEqual({ text: 'Install it there', href: 'https://github.com/EvanZhang008/open-walnut/blob/main/docs/reference/plugin-on-another-machine.md#install-it-on-that-machine' })
      expect(fell('load').helpLink).toBeUndefined()
      expect(fell('code').help.text).toContain('Install it there')
    })

    it('the retry key of a machine that is offline says so and what to do, and is not a promise that it works', () => {
      const offline = [cloudBox, { ...homeMac, connected: false }, homePc]
      for (const kind of ['load', 'silent'] as const) {
        expect(fell(kind, { hosts: offline }).retry).toMatchObject({ host: 'home-mac', action: 'Try Home Mac again', offline: "Home Mac is offline. Try again when it's back." })
        expect(fell(kind).retry!.offline).toBeUndefined()
      }
    })

    it('after a retry was taken the row says it is trying that machine again, until a state is confirmed', () => {
      const trying = runsOnView(base({ chosen: 'home-mac', placedOn: 'home-mac', placedOwn: false, liveThere: false, reportStands: true, runsHereNow: false, tryingAgain: true, handover: { stage: 'stopping-here', waitingOn: [], silent: false } }))
      expect(trying.help.text).toBe('Trying Home Mac again. Stopping here first. It starts on Home Mac next: nothing to do.')
      expect(trying.help.tone).toBeNull()
      const waiting = runsOnView(base({ chosen: 'home-mac', placedOn: 'home-mac', liveThere: false, reportStands: true, runsHereNow: false, tryingAgain: true }))
      expect(waiting.help.text).toBe('Trying Home Mac again. Starting on Home Mac.')
      // Once it runs there (confirmed), the row says where it runs and nothing of trying.
      expect(runsOnView(base({ chosen: 'home-mac', placedOn: 'home-mac', liveThere: true, reportStands: true, runsHereNow: false, tryingAgain: true })).help.text).not.toContain('Trying')
    })

    it('no fallback row ever says "Pick it again", and the old "Set to run on ... but it runs here" wording is gone', () => {
      for (const kind of ['code', 'load', 'silent'] as const) {
        const text = JSON.stringify(fell(kind))
        expect(text).not.toMatch(/Pick it again/)
        expect(text).not.toMatch(/but it runs here/)
      }
    })

    it('a fallback that waits for the other side to confirm its stop says it will run here once it does', () => {
      expect(fell('load', { runsHereNow: false }).help.text).toBe('Will run here on cloud-box once Home Mac confirms it stopped: Home Mac could not load it.')
    })
  })

  // Review 2026-11-30: the words are true in every state.
  describe('words true in every state (review findings 8, 10, 11, 12, 16)', () => {
    const acme = { ...imap, id: 'acme-relay', name: 'Acme Relay' }
    const own = (over: Partial<RunsOnInput> = {}) => runsOnView(input({ formerLeader: null, chosen: 'home-pc', placedOn: 'home-pc', placedOwn: true, ...over }))

    it('the sign-in step is named only while H runs it, and only what is known: Calendar on a Mac, IMAP Mail in the Mail app, anything else only whose sign-in', () => {
      expect(own({ liveThere: false }).signIn).toBeUndefined()
      expect(own({ liveThere: false }).help.text).not.toContain('sign-in')
      const mac = runsOnView(input({ formerLeader: null, chosen: 'home-mac', placedOn: 'home-mac', placedOwn: true }))
      expect(mac.signIn!.words).toBe('On Home Mac, open System Settings > Internet Accounts, select or add your account, then turn on Calendars')
      // IMAP Mail: the Mail app, said once on the row (its page has no such area).
      const mail = runsOnView(input({ plugin: imap, formerLeader: null, chosen: 'home-pc', placedOn: 'home-pc', placedOwn: true, liveThere: true }))
      expect(mail.signIn).toBeUndefined()
      expect(mail.help.text).toBe('Runs on home-pc, as you chose, and stays there if Walnut moves. In Walnut, open Mail and choose Add account. Walnut saves the sign-in only on home-pc.')
      // An installed plugin: unknown, so only whose sign-in.
      const acme = runsOnView(input({ plugin: { ...imap, id: 'acme-relay', name: 'Acme Relay' }, strict: true, formerLeader: null, chosen: 'home-pc', placedOn: 'home-pc', placedOwn: true, liveThere: true }))
      expect(acme.help.text).toBe('Runs on home-pc, as you chose, and stays there if Walnut moves. Uses home-pc\'s own sign-in.')
    })

    it('the sentences never claim a sign-in state (no "starts empty", no "Sign in on")', () => {
      for (const v of [own({ liveThere: true }), runsOnView(input({ formerLeader: null, chosen: 'home-mac', placedOn: 'home-mac', placedOwn: true }))]) {
        expect(JSON.stringify(v)).not.toContain('starts empty')
        expect(JSON.stringify(v)).not.toContain('Sign in on')
      }
    })

    it('Mail on a machine says in Details what stays on it (accounts, drafts, rules, unsubscribe records), never Inbox Triage, and not on the row', () => {
      const v = runsOnView(input({ plugin: { ...imap, id: 'mail', name: 'Mail' }, formerLeader: null, chosen: 'home-pc', placedOn: 'home-pc', placedOwn: true, liveThere: true }))
      expect(v.details).toContain('Mail accounts, drafts, rules and unsubscribe records stay on the machine that runs it, and a machine it moves to starts empty.')
      expect(v.details).not.toContain('Inbox Triage')
      expect(v.help.text).not.toContain('unsubscribe')
    })

    it('before choosing, the menu line of a machine says what Mail stops there: topics cannot send or receive email', () => {
      for (const id of ['mail', 'mail-imap']) {
        const v = runsOnView(input({ plugin: { ...imap, id, name: 'Mail' }, formerLeader: null, chosen: null, placedOn: null, automaticOn: null, runsHereNow: true }))
        expect(option(v, 'home-mac').detail).toContain("Topics can't send or receive email through Mail while it runs there")
      }
      // Another plugin says nothing of it.
      expect(option(runsOnView(input({ plugin: { ...imap, id: 'acme-relay', name: 'Acme Relay' }, formerLeader: null, chosen: null, placedOn: null, automaticOn: null })), 'home-mac').detail).not.toContain('Topics')
    })

    it('Calendar and IMAP Mail on different machines: both rows say IMAP-account calendars cannot be read meanwhile, and the pick is still allowed', () => {
      const apart = { mailCalendarApart: true }
      const sentence = 'Calendar and IMAP Mail run on different machines, so calendars of IMAP accounts cannot be read meanwhile.'
      const cal = runsOnView(input({ ...apart, formerLeader: null, chosen: 'home-mac', placedOn: 'home-mac', placedOwn: true }))
      const mail = runsOnView(input({ ...apart, plugin: imap, formerLeader: null, chosen: 'home-pc', placedOn: 'home-pc', placedOwn: true, liveThere: true }))
      expect(cal.help.text).toContain(sentence)
      expect(mail.help.text).toContain(sentence)
      expect(option(mail, 'home-pc').enabled).toBe(true)
      // Together (the fact is absent), neither says it.
      expect(runsOnView(input({ formerLeader: null, chosen: 'home-mac', placedOn: 'home-mac', placedOwn: true })).help.text).not.toContain('IMAP accounts')
      // A plugin that is neither says nothing of it.
      expect(runsOnView(input({ ...apart, plugin: { ...imap, id: 'ms-todo', name: 'To Do' } })).help.text).not.toContain('IMAP accounts')
    })

    it('a machine whose Walnut is too old to run it: the row says it stopped and what to do, never that it is starting', () => {
      const acme = { ...imap, id: 'acme-relay', name: 'Acme Relay' }
      const acmeInput = { plugin: acme, strict: true, formerLeader: null, chosen: 'home-pc', placedOn: 'home-pc', placedOwn: true, liveThere: false, reportStands: true, runsHereNow: false, tooOld: true } as const
      const v = runsOnView(input({ ...acmeInput }))
      expect(v.help).toEqual({ text: 'Stopped: Walnut on home-pc is too old to run it. Update Walnut there, or choose another machine.', tone: 'warning' })
      expect(JSON.stringify(v)).not.toContain('Starting on')
      // Without the fact it is the starting words as before.
      expect(runsOnView(input({ ...acmeInput, tooOld: false })).help.text).toBe('Starting on home-pc.')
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

    // Sol round 2: the waiting row names the stage; "about 3 minutes" is what happens when the other side stays silent.
    describe('an installed plugin waiting for its handover', () => {
      const wait = (handover: RunsOnInput['handover'], over: Partial<RunsOnInput> = {}) => runsOnView(input({ plugin: acme, strict: true, chosen: 'home-pc', formerLeader: null, placedOn: 'home-pc', placedOwn: true, liveThere: false, reportStands: true, handover, ...over })).help
      it('stopping on this machine first', () => {
        expect(wait({ stage: 'stopping-here', waitingOn: [], silent: false })).toEqual({ text: 'Stopping here first. It starts on home-pc next: nothing to do.', tone: null })
      })
      it('waiting for a machine to confirm its stop, which has not gone silent', () => {
        expect(wait({ stage: 'confirming', waitingOn: ['Home Mac'], silent: false }).text).toBe('Waiting for Home Mac to confirm it stopped. It starts on home-pc next: nothing to do.')
      })
      it('waiting for a machine that stays silent: the timeout is what happens after it', () => {
        expect(wait({ stage: 'confirming', waitingOn: ['Home Mac'], silent: true }).text)
          .toBe('Waiting for Home Mac to confirm it stopped. It starts on home-pc next: nothing to do. If Home Mac stays silent for about 3 minutes, it counts as stopped.')
      })
      it('starting there now', () => {
        expect(wait(undefined).text).toBe('Starting on home-pc.')
      })
      it('a target that has not answered yet says the timeout as what happens next', () => {
        expect(wait(undefined, { reportStands: false }).text).toBe('Starting on home-pc: it has not answered yet. If it stays silent for about 3 minutes, it runs here instead.')
      })
      // Review round 1, finding 5: while its link is up the leader never takes it over (that machine may hear it still), so no time is promised.
      it('a target whose link stays up: what it waits for instead of a time; one Walnut is updating: it stays there', () => {
        expect(wait(undefined, { reportStands: false, waitHeld: 'link-up' }).text).toBe('Starting on home-pc: it has not answered yet. If the link to home-pc closes, it runs here about 2 minutes later.')
        expect(wait(undefined, { reportStands: false, waitHeld: 'updating' }).text).toBe('Walnut on home-pc is updating: Acme Relay stays on home-pc and is not run here meanwhile.')
        expect(wait({ stage: 'confirming', waitingOn: ['Home Mac'], silent: false }, { reportStands: false, waitHeld: 'link-up' }).text).not.toContain('3 minutes')
      })
      it('a plugin this server still runs, with no handover under way, is never said to be starting elsewhere (a solo leader\'s built-in with no runner holding it)', () => {
        const here = wait(undefined, { reportStands: false, runsHereNow: true })
        expect(here.text).not.toContain('Starting on')
        expect(here.text).toBe('home-pc is not answering, so Acme Relay runs here for now.')
        // A handover the runner names is said as its stage, whether or not it still runs here.
        expect(wait({ stage: 'stopping-here', waitingOn: [], silent: false }, { runsHereNow: true }).text).toBe('Stopping here first. It starts on home-pc next: nothing to do.')
      })
      // The two-machine rehearsal (check 3b): moved back here, it ran nowhere for about 18 s while the row said it runs here.
      it('coming back here: the stage while the machine that ran it confirms its stop, never "runs where Walnut runs" while nothing runs it', () => {
        const back = (handover: RunsOnInput['handover'], over: Partial<RunsOnInput> = {}) => runsOnView(input({ plugin: acme, strict: true, chosen: null, formerLeader: null, placedOn: null, automaticOn: null, liveThere: false, reportStands: false, runsHereNow: false, handover, ...over })).help
        expect(back({ stage: 'confirming', waitingOn: ['home-pc'], silent: false })).toEqual({ text: 'Waiting for home-pc to confirm it stopped. It starts here on cloud-box next: nothing to do.', tone: null })
        expect(back({ stage: 'confirming', waitingOn: ['home-pc'], silent: true }).text)
          .toBe('Waiting for home-pc to confirm it stopped. It starts here on cloud-box next: nothing to do. If home-pc stays silent for about 3 minutes, it counts as stopped.')
        // Confirmed (no handover holds it): the settled words, as before.
        expect(back(undefined).text).toBe('Runs where Walnut runs, now cloud-box, and moves with it.')
        expect(back(undefined, { runsHereNow: true }).text).toBe('Runs where Walnut runs, now cloud-box, and moves with it.')
        // Review round 1, finding 6: the experiment turned off while a runner still waits for that machine's stop says the same.
        expect(back({ stage: 'confirming', waitingOn: ['home-pc'], silent: false }, { experimentOn: false }).text)
          .toBe('Waiting for home-pc to confirm it stopped. It starts here on cloud-box next: nothing to do.')
        expect(back(undefined, { experimentOn: false }).text).toBe('Runs where Walnut runs, now cloud-box, and moves with it.')
        // A plugin whose sends are counted has no such handover: unchanged.
        expect(runsOnView(input({ plugin: acme, strict: false, chosen: null, formerLeader: null, placedOn: null, automaticOn: null, liveThere: false, handover: { stage: 'confirming', waitingOn: ['home-pc'], silent: false } })).help.text)
          .toBe('Runs where Walnut runs, now cloud-box, and moves with it.')
      })
      it('"about 3 minutes" appears only where the other side really does not answer', () => {
        expect(wait({ stage: 'stopping-here', waitingOn: [], silent: false }).text).not.toContain('3 minutes')
        expect(wait({ stage: 'confirming', waitingOn: ['Home Mac'], silent: false }).text).not.toContain('3 minutes')
        expect(wait(undefined).text).not.toContain('3 minutes')
      })
    })

    it('an installed plugin\'s handover and passwords are explained in Details (only the handover for a built-in one without the passwords line where none applies)', () => {
      const v = runsOnView(input({ plugin: acme, strict: true, formerLeader: null, chosen: 'home-pc', placedOn: 'home-pc', placedOwn: true, liveThere: true, hosts: [cloudBox, homeMac, homePc] }))
      expect(v.details).toContain('Acme Relay stops where it runs now before it starts on home-pc, so it never runs on two machines at once. Set any password or key it needs on home-pc: none is sent there.')
      expect(v.help.text).not.toContain('none is sent there')
      // On the machine that led before the plugin is handed that home: no password line.
      const home = runsOnView(input({ plugin: acme, strict: true, formerLeader: 'home-mac', chosen: 'home-mac', placedOn: 'home-mac', liveThere: true }))
      expect(home.details ?? '').not.toContain('none is sent there')
    })
  })

  // Review round 4, M1: a gate a send cannot pass. New choices are refused with the reason and what to do; a plugin already
  // pinned on a machine keeps running there, and its sends wait for the gate (N5); Automatic that runs here never says "choose another machine".
  describe('a send gate that is shut', () => {
    const mail = { ...imap, id: 'mail', name: 'Mail' }
    const shut = (why: 'waiting' | 'trial' | 'isolated', over: Partial<RunsOnInput> = {}) => runsOnView(input({ plugin: mail, sendGate: why, placedOn: null, automaticOn: null, formerLeader: null, ...over }))
    const SHORT = "Unavailable: Walnut can't prevent duplicate sends from a second machine right now."

    it('greys every other machine with one short line, and Automatic stays here', () => {
      for (const why of ['waiting', 'trial', 'isolated'] as const) {
        const v = shut(why)
        expect(option(v, 'home-mac')).toMatchObject({ enabled: false, detail: `macOS: ${SHORT}` })
        expect(option(v, 'home-pc')).toMatchObject({ enabled: false, detail: `Windows: ${SHORT}` })
        expect(option(v, '').enabled).toBe(true)
      }
    })

    it('the menu says what to do, by reason, and never links a guide', () => {
      expect(shut('isolated').menuNote).toBe('This Walnut is a test copy of your data and never changes your real accounts, so it cannot count a send from another machine.')
      expect(shut('isolated')).not.toHaveProperty('menuLink')
      expect(shut('waiting').menuNote).toBe('Waiting for Walnut to reach the machines that confirm it can send, then try again.')
      expect(shut('waiting')).not.toHaveProperty('menuLink')
      expect(shut('trial').menuNote).toBe('Finish moving Walnut, then try again.')
    })

    it('Automatic that runs here says nothing about choosing another machine', () => {
      const v = shut('waiting')
      expect(v.state).toBe('automatic')
      expect(JSON.stringify(v)).not.toContain('choose another machine')
    })

    it('a pick that is not running there says the reason by what to do, never "choose another machine"', () => {
      const v = shut('waiting', { chosen: 'home-pc', placedOn: null })
      expect(v.help.text).toBe('Set to run on home-pc, but Walnut cannot send from there now. Waiting for Walnut to reach the machines that confirm it can send, then try again.')
      expect(v.help.text).not.toContain('choose another machine')
    })

    it('decided: a plugin already pinned and running on that machine keeps running, is not greyed, and the row says nothing new', () => {
      const v = shut('waiting', { chosen: 'home-pc', placedOn: 'home-pc', placedOwn: true, liveThere: true, formerLeader: null })
      expect(v.state).toBe('chosen')
      expect(v.help.text).toBe('Runs on home-pc, as you chose, and stays there if Walnut moves. In Walnut, open Mail and choose Add account. Walnut saves the sign-in only on home-pc.')
      expect(option(v, 'home-pc')).toMatchObject({ enabled: true, picked: true })
      // Another machine is a new choice: refused.
      expect(option(v, 'home-mac').enabled).toBe(false)
    })

    it('a plugin that sends nothing the leader counts (no gate) is not greyed', () => {
      expect(option(shut('waiting', { sendGate: undefined }), 'home-pc').enabled).toBe(true)
    })
  })

  it('a plugin with no backend and no jobs has no row', () => {
    expect(runsOnView(input({ plugin: { ...imap, hasBackend: false } })).applies).toBe(false)
  })
})
