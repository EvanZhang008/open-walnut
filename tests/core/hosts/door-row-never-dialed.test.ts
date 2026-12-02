/**
 * A door row (`transport: door`, the old leader's machine after a switch; host-transports.ts) is never
 * dialled: its hostname `<key>.walnut-door.invalid` names nothing, and every way that would dial it
 * stops first with the one sentence (DoorOnlyHostError, a coded refusal and a `no-link` failure): the
 * link and its target, the SSH destination and the dial, a terminal, VS Code, Connect now, a copy's
 * link (the transfer resolver). A row that lost its transport and kept the door's hostname stops the
 * same way. Its status says in one short line whether it is dialed in, and whether this Walnut's door is open,
 * and that it is connected through its door while its door socket is linked. Which files ask for an SSH route, and where each stops a door row, is the link
 * ratchet's (tests/core/hosts/link-ratchet.test.ts DOOR_STOP).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-door-row-never-dialed'))

const ROWS: Record<string, Record<string, unknown>> = {
  'old-box': { hostname: 'old-box.walnut-door.invalid', label: 'Old box', transport: 'door', enabled: true },
  // Written back by an editor or an older Walnut that dropped the field: the hostname alone says it.
  'old-copy': { hostname: 'old-copy.walnut-door.invalid', enabled: true },
}
vi.mock('../../../src/core/config-manager.js', async (orig) => ({
  ...(await orig<object>()),
  getConfig: async () => ({ hosts: ROWS }),
}))

import { codedRefusalOf } from '../../../src/lib/coded-refusal.js'
import { DoorOnlyHostError, doorDialedIn, setDoorDialedIn } from '../../../src/core/hosts/host-transports.js'
import { setLeaderDoorOpen } from '../../../src/core/leader-doors.js'
import { forgetLinkTarget, link, linkTarget } from '../../../src/core/hosts/link.js'
import { buildHostStatus, hostHasSshRoute, hostTerminalNow } from '../../../src/core/hosts/host-status.js'
import { sshDestination } from '../../../src/providers/session-io.js'
import { getDaemonConnection } from '../../../src/providers/daemon-connection.js'
import { linkFailureKind } from '../../../src/providers/link-failure.js'

const config = { hosts: ROWS } as never
const SENTENCE = /^Old box is reached only through its door: it dials in to this Walnut, and Walnut has no link of its own to it/

/** A door refusal: the error, its coded answer (409 host_door_only) and its no-link mark. */
function isDoorRefusal(err: unknown, sentence: RegExp = /is reached only through its door/): void {
  expect(err).toBeInstanceOf(DoorOnlyHostError)
  expect(codedRefusalOf(err)).toMatchObject({ status: 409, code: 'host_door_only' })
  expect((err as Error).message).toMatch(sentence)
}

afterEach(() => {
  setDoorDialedIn(() => false)
  setLeaderDoorOpen('/host-door', false)
  for (const k of Object.keys(ROWS)) forgetLinkTarget(k)
})

describe('a door row is never dialled', () => {
  it('its target names the door, never an address, and has no SSH route or destination', () => {
    for (const host of Object.keys(ROWS)) {
      const t = linkTarget(host, config)
      expect(t).toEqual({ hostname: `${host}.walnut-door.invalid`, via: 'door' })
      expect(hostHasSshRoute(ROWS[host] as never)).toBe(false)
      let caught: unknown
      try { sshDestination(t) } catch (err) { caught = err }
      isDoorRefusal(caught)
      expect(linkFailureKind(caught)).toBe('no-link')
    }
  })

  it('the dial and link() refuse it before anything is dialled, in the door sentence', async () => {
    const err = await getDaemonConnection('old-box', linkTarget('old-box', config)).catch((e: unknown) => e)
    isDoorRefusal(err)
    expect(linkFailureKind(err)).toBe('no-link')
    // The door sentence names the path: a dial of `*.walnut-door.invalid` or a wait for a link
    // ends in another error (a name that resolves nowhere, a link that did not come).
    for (const host of Object.keys(ROWS)) {
      const refused = await link(host).catch((e: unknown) => e)
      isDoorRefusal(refused)
      expect(linkFailureKind(refused)).toBe('no-link')
    }
    isDoorRefusal(await link('old-box').catch((e: unknown) => e), SENTENCE)
  })

  it('a terminal, VS Code and Connect now answer the sentence', async () => {
    const { resolveTerminalRoute } = await import('../../../src/web/terminal/terminal-route.js')
    isDoorRefusal(await resolveTerminalRoute('old-box').catch((e: unknown) => e), /^Old box is reached only through its door: .*, so a terminal cannot open there$/)
    expect(hostTerminalNow(ROWS['old-box'] as never, { connected: false, phase: 'idle' } as never, 'Old box')).toMatch(/so a terminal cannot open there$/)
    const { buildSessionVscodeUri } = await import('../../../src/core/session-vscode-uri.js')
    const vscode = await buildSessionVscodeUri({ host: 'old-box', cwd: '/work/repo' } as never).catch((e: unknown) => e)
    expect((vscode as Error).message).toMatch(/^Old box is reached only through its door: .*, so VS Code cannot open its folders$/)
    const { connectHostNow } = await import('../../../src/core/hosts/host-connect-action.js')
    const connect = await connectHostNow('old-box')
    expect(connect).toMatchObject({ httpStatus: 409, body: { code: 'host_door_only' } })
    expect((connect as { body: { error: string } }).body.error).toMatch(/^Old box is reached only through its door: .*, so it connects when it dials in$/)
  })

  it('a copy\'s link says the sentence at once, never a wait for a link that cannot come', async () => {
    const { hostCanMove } = await import('../../../src/core/transfer/daemon-transfer-client.js')
    const { withLinkWait } = await import('../../../src/core/transfer/link-wait.js')
    // A link wait of ten minutes, longer than any test may run: only a refusal before any wait returns.
    isDoorRefusal(await withLinkWait(600_000, () => hostCanMove('old-box')).catch((e: unknown) => e))
  })

  it('its status says how it is reached, and connected through its door while its door socket is linked', () => {
    const state = { connected: false, phase: 'idle', phaseElapsedMs: 0, connectElapsedMs: 0 } as never
    const away = buildHostStatus('old-box', ROWS['old-box'] as never, state)
    // One short line; the door sentence and what makes it dial in are its Details' (web doorDetail).
    expect(away).toMatchObject({ connected: false, steps: [], door: { linked: false, open: false }, ssh: false, via: 'door' })
    expect(away.phaseLabel).toBe('Not dialed in: this Walnut\'s door is closed')
    setLeaderDoorOpen('/host-door', true)
    expect(buildHostStatus('old-box', ROWS['old-box'] as never, state)).toMatchObject({ door: { linked: false, open: true }, phaseLabel: 'Not dialed in: it dials in while Walnut runs on Old box' })
    // Its daemon is its own Walnut's to update: the door kind's sentence (daemon-update-paths.ts), never an SSH one.
    expect(away.daemonUpdateHow).toMatch(/^Old box is reached only through its door: .*, so Walnut on Old box updates its daemon there itself$/)
    setDoorDialedIn((h) => h === 'old-box')
    expect(doorDialedIn('old-box')).toBe(true)
    const linked = buildHostStatus('old-box', ROWS['old-box'] as never, state)
    expect(linked).toMatchObject({ connected: false, door: { linked: true } })
    expect(linked.phaseLabel).toBe('Connected through its door: Old box dialed in to this Walnut')
  })
})
