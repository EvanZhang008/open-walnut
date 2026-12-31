/**
 * What a held phone message says it waits on (core/send-wait.ts), and the guard of the class: the Mac
 * is named only when the Mac is what holds the message.
 *
 * Every hold says by what it is held (a type the compiler asks for), the sentence is made in one
 * place, and no app writes one of its own.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const HOST = 'devbox'
const LABEL = 'devbox'
const link = vi.hoisted(() => ({ up: new Set<string>(), hostSince: 0, macSilent: false }))
vi.mock('../../src/web/ws/bridge-registry.js', () => ({
  bridgeForHost: (host: string) => ({ connected: link.up.has(host) }),
  bridgeHosts: () => [...link.up].map((hostAlias) => ({ hostAlias, since: link.hostSince })),
}))
vi.mock('../../src/core/leader/mac-heard.js', () => ({ macKnownSilent: async () => link.macSilent }))

const { waitOf, heldByDirect, MAC_ALIAS, SOON_MS } = await import('../../src/core/send-wait.js')
type HeldBy = import('../../src/core/send-wait.js').HeldBy

const row = (heldBy: HeldBy | undefined, over: Record<string, unknown> = {}) =>
  ({ host: HOST, hostName: LABEL, at: new Date().toISOString(), acceptedAt: Date.now(), ...(heldBy ? { heldBy } : {}), ...over })
const CAUSES: ReadonlyArray<HeldBy | undefined> = [undefined, 'host', 'refused', 'mac-copy', 'mac', 'mac-link']

beforeEach(() => { link.up = new Set([HOST, MAC_ALIAS]); link.hostSince = 0; link.macSilent = false })

describe('what a held message says it waits on', () => {
  it('nothing holds it: nothing is said, the Mac here, asleep or gone', async () => {
    expect(await waitOf(row(undefined))).toBeNull()
    link.macSilent = true
    expect(await waitOf(row(undefined))).toBeNull()
    link.up.delete(MAC_ALIAS)
    expect(await waitOf(row(undefined))).toBeNull()
  })

  it('its host holds it: the host is named, whatever the Mac does', async () => {
    for (const macUp of [true, false]) {
      if (!macUp) link.up.delete(MAC_ALIAS)
      expect(await waitOf(row('host'))).toEqual({ waitingFor: HOST, waitingForName: LABEL, heldNote: `Can't reach ${LABEL} right now.` })
      expect(await waitOf(row('refused'))).toEqual({ waitingFor: HOST, waitingForName: LABEL, heldNote: `${LABEL} could not take it yet. Walnut keeps trying.` })
    }
  })

  it('a host off the companion is what any message for it waits on', async () => {
    link.up = new Set()
    for (const by of CAUSES) expect((await waitOf(row(by)))?.waitingForName, String(by)).toBe(LABEL)
  })

  it('the Mac holds it: the Mac is named while it is away or not linked to the host, and no longer once its word is a moment away', async () => {
    expect(await waitOf(row('mac-link'))).toEqual({ waitingFor: '', waitingForName: 'your Mac', heldNote: `Your Mac can't reach ${LABEL} right now.` })
    expect(await waitOf(row('mac'))).toBeNull()
    expect((await waitOf(row('mac', { acceptedAt: Date.now() - SOON_MS })))?.heldNote).toBe('Your Mac has not answered for it yet.')
    link.macSilent = true
    const away = { waitingFor: '', waitingForName: 'your Mac', heldNote: "Your Mac isn't connected right now." }
    expect(await waitOf(row('mac'))).toEqual(away)
    expect(await waitOf(row('mac-link'))).toEqual(away)
  })

  it('a host whose server just came back is what the Mac link waits on', async () => {
    link.hostSince = Date.now()
    expect(await waitOf(row('mac-link', { acceptedAt: Date.now() - 5_000 }))).toMatchObject({ waitingForName: LABEL, heldNote: `${LABEL} is reconnecting.` })
  })

  it('a session on the Mac waits on the Mac, and on nothing while the Mac takes it', async () => {
    const onMac = { host: MAC_ALIAS, hostName: undefined }
    expect(await waitOf(row(undefined, onMac))).toBeNull()
    link.up.delete(MAC_ALIAS)
    expect(await waitOf(row(undefined, onMac))).toEqual({ waitingFor: '', waitingForName: 'your Mac', heldNote: "Can't reach your Mac right now." })
    // Whatever held it, it is the Mac and never "your Mac can't reach your Mac".
    link.up.add(MAC_ALIAS)
    link.hostSince = Date.now()
    for (const by of CAUSES) {
      const said = await waitOf(row(by, { ...onMac, acceptedAt: Date.now() - SOON_MS }))
      expect(said?.heldNote ?? '', String(by)).not.toMatch(/Mac can't reach|^your Mac/)
      if (by) expect(said?.waitingForName, by).toBe('your Mac')
    }
  })

  it('a direct delivery that sent nothing is held by what stopped it', () => {
    const sent = { kind: 'transport', offline: false, notSent: true } as const
    // The session could not start, or its host is busy: never the Mac, where the host can do it without the Mac.
    expect(heldByDirect({ kind: 'refused' }, true)).toBe('refused')
    expect(heldByDirect({ ...sent, sessionOnly: true }, true)).toBe('refused')
    expect(heldByDirect(sent, true)).toBe('host')
    expect(heldByDirect({ kind: 'transport', offline: true }, true)).toBe('host')
    // One of its deliveries is still running.
    expect(heldByDirect({ kind: 'transport', offline: false }, true)).toBeNull()
    expect(heldByDirect({ kind: 'transport', offline: true, hostJudged: true }, true)).toBe('host')
    // Only the Mac can start it there, or the host takes it from the Mac alone.
    expect(heldByDirect({ kind: 'refused' }, false)).toBe('mac-link')
    expect(heldByDirect({ ...sent, sessionOnly: true, notOwner: true }, true)).toBe('mac-link')
    // Its task is moving, which the Mac does.
    expect(heldByDirect({ kind: 'transport', offline: true, sessionOnly: true }, true)).toBe('mac')
  })

  it('a copy the Mac may hold is said to wait on the Mac only once it did not go within seconds', async () => {
    const now = Date.now()
    for (const silent of [false, true]) {
      link.macSilent = silent
      expect(await waitOf(row('mac-copy', { acceptedAt: now - SOON_MS + 1 }), now)).toBeNull()
      expect(await waitOf(row('mac-copy', { acceptedAt: now - SOON_MS }), now))
        .toEqual({ waitingFor: '', waitingForName: 'your Mac', heldNote: silent ? "Your Mac isn't connected right now." : 'Your Mac has not taken it yet.' })
    }
  })
})

/** Source with its comments blanked: words in a comment are never shown. */
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const root = path.resolve(import.meta.dirname, '../..')
function files(dir: string, ends: RegExp): Array<{ rel: string; text: string }> {
  return fs.readdirSync(path.join(root, dir), { recursive: true, encoding: 'utf-8' })
    .filter((f) => ends.test(f) && !f.includes('node_modules'))
    .map((f) => ({ rel: `${dir}/${f}`, text: code(fs.readFileSync(path.join(root, dir, f), 'utf-8')) }))
}

describe('the class: nobody else says a message waits for the Mac', () => {
  it('the server writes who a held message waits on in one file', () => {
    const elsewhere = files('src', /\.ts$/)
      .filter((f) => /\b(waitingForName|heldNote):\s*["'`]/.test(f.text)).map((f) => f.rel)
    expect(elsewhere).toEqual(['src/core/send-wait.ts'])
  })

  it('no app guesses it: a sentence that says a wait on the Mac belongs to something only the Mac does', () => {
    const says = /"[^"\n]*(?:[Ww]aiting (?:for|on) (?:your |the )?Mac|(?:[Yy]our|the) Mac is back|Mac (?:was|is) away[^"\n]*(?:kept|held|gets))[^"\n]*"/
    // Each: what waits there, which is no message to a session.
    const ONLY_THE_MAC = [
      'ios-native/Walnut/API/ModelsInbox.swift', // a letter's reply the server marks held for the Mac
      'ios-native/Walnut/Stores/TaskTransfers.swift', // a task's move to another machine
      'ios-native/Walnut/Talk/TalkOutbox.swift', // words still on the phone: the server said the Mac is not connected
      'ios-native/Walnut/Views/Inbox/LetterReplyStatus.swift', // the same letter's reply
      'ios-native/Walnut/Views/Sessions/TaskTransferSheet.swift', // the same move
    ]
    const found = ['Walnut', 'WalnutWidgets', 'WalnutShare', 'Shared'].flatMap((d) => files(`ios-native/${d}`, /\.swift$/))
      .filter((f) => says.test(f.text)).map((f) => f.rel).sort()
    expect(found).toEqual(ONLY_THE_MAC)
  })

  it('the web says a send waits for the Mac only on another host\'s copy, of a session that host does not run', () => {
    const says = /sending waits until|[Ww]aiting (?:for|on) (?:your |the )?Mac/
    const found = files('web/src', /\.tsx?$/).filter((f) => says.test(f.text))
    expect(found.map((f) => f.rel).sort()).toEqual(['web/src/components/layout/AwayLine.tsx', 'web/src/components/sessions/SessionPanel.tsx'])
    // One test decides both (leader-presence.ts isMacSessionAway): the send is refused there without the Mac.
    const panel = found.find((f) => f.rel.endsWith('SessionPanel.tsx'))!.text
    expect(panel).toMatch(/macSessionAway = useMacSessionAway\(session\)/)
    expect(panel).toMatch(/macSessionAway \? leaderText\('Your Mac is away: sending waits/)
  })
})
