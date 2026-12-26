/**
 * Settings names the server's own machine by the platform the server reports (GET /api/config
 * `platform`, web/src/utils/host-display-label.ts): "this computer" on a Linux leader, and on a Mac
 * the same words as before, byte for byte. The sentences are read when shown, never at module
 * load, so a platform noted after the console started still changes them.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/components/common/AgentText', () => ({ AgentText: () => null }))
import { noteServerPlatform } from '../../web/src/utils/host-display-label'
import { companionUpdatesSentence } from '../../web/src/components/settings/sections/cloud/companion-updates-copy'
import { mcpServerHelp } from '../../web/src/components/settings/plugin-mcp-model'
import { deriveWays, type WaysInput } from '../../web/src/components/settings/sections/cloud/ways-model'
import { cloudUnpairedNotice, unpairSelfWarning } from '../../web/src/components/settings/sections/cloud/device-rows-copy'
import { followerSearchHelp, type FollowerSearchStatus } from '../../web/src/components/settings/sections/companion-search-copy'
import { refusedText } from '../../web/src/components/settings/sections/replica-removal-status'
import { engineOptionsFor, setupHelpText } from '../../web/src/components/settings/sections/stt-setup-plan'
import { CORE_SETTINGS_CONTRIBUTIONS } from '../../web/src/components/settings/core-settings-registry'
import { corePaneFilterEntry } from '../../web/src/components/settings/settings-routing'
import type { McpServerStatus } from '../../web/src/api/mcp'

afterEach(() => {
  noteServerPlatform({ platform: 'darwin' })
})

const ways = (patch: Partial<WaysInput> = {}): WaysInput => ({
  listState: 'ready', phoneUses: [], targets: [], cloudError: null, cloudUnpaired: false,
  tailscale: { installed: false, running: false }, expose: null, ...patch,
})
const follower = (state: FollowerSearchStatus['state']): FollowerSearchStatus => ({
  id: 'c', kind: 'companion', label: 'Cloud', mode: 'auto', state, checkedAt: 0,
})
const paneDescription = (id: string): string => CORE_SETTINGS_CONTRIBUTIONS.find((c) => c.id === id)!.description

/** One sentence from each converted kind: a copy function, a model, the pane registry. */
function sentences(): string[] {
  const tailscale = deriveWays(ways()).ways.find((w) => w.id === 'tailscale')!
  const unpaired = deriveWays(ways({ cloudUnpaired: true })).ways.find((w) => w.id === 'cloud')!
  const whisper = engineOptionsFor({ os: 'linux', arch: 'x64' }, 'whisper-server').find((o) => o.value === 'whisper-server')!
  return [
    companionUpdatesSentence({ state: 'no_companion' } as never),
    companionUpdatesSentence({ state: 'current', mine: '0.7.1' } as never),
    mcpServerHelp({ state: 'ready', sessions: 'all', toolCount: 3 } as McpServerStatus),
    tailscale.what,
    tailscale.status,
    unpaired.status,
    cloudUnpairedNotice(),
    unpairSelfWarning(),
    followerSearchHelp(follower('mac-keyword-only')).text,
    refusedText('notes', { entries: 3 } as never),
    whisper.description,
    setupHelpText({}),
    paneDescription('devices-wifi'),
    paneDescription('remote-hosts'),
  ]
}

const MAC = [
  'This Mac has no link to the companion to send builds over.',
  "Runs this Mac's build (0.7.1).",
  '3 tools. Sessions on this Mac can use all its tools.',
  'A private network between this Mac and your phone. The phone talks to this Mac directly.',
  'Not installed on this Mac.',
  'This Mac is no longer paired with it.',
  'This Mac is no longer paired with the cloud companion.',
  'Unpairing this Mac stops cloud sync, cuts your phones off from this Mac through the companion, takes the Cloud host offline, and cuts off machines that connect only through its relay. Pairing it again needs a new token made on the companion.',
  'This Mac searches by keyword only, so there is nothing to copy.',
  'This Mac has 3 notes now, far fewer than the copy there. Walnut kept them there, in case this Mac lost them by mistake. If you removed them on purpose, remove them there too.',
  'Runs on this Mac; works on any Mac.',
  'Everything it needs is already on this Mac.',
  "This Mac's own address on your home network: a phone or browser on the same Wi-Fi opens Walnut straight from this Mac.",
  'Machines Walnut runs work on: this Mac, SSH hosts, and machines that joined with a link.',
]

describe('Settings names the server\'s own machine by its platform', () => {
  it('reads "this computer" on a server that is not a Mac', () => {
    noteServerPlatform({ platform: 'linux', role: 'leader' })
    const got = sentences()
    expect(got).toEqual(MAC.map((s) => s.replaceAll('this Mac', 'this computer').replaceAll('This Mac', 'This computer').replace('any Mac', 'any computer')))
    expect(got.join('\n')).not.toMatch(/\bMac\b/)
  })

  it('reads as it always did on a Mac, byte for byte', () => {
    noteServerPlatform({ platform: 'linux', role: 'leader' })
    noteServerPlatform({ platform: 'darwin' })
    expect(sentences()).toEqual(MAC)
  })

  it('names the machine after a leader switch, for a window elsewhere (serverMachine), and goes back when it is gone', () => {
    noteServerPlatform({ platform: 'linux', role: 'leader', serverMachine: 'Alpha box' })
    expect(sentences()).toEqual(MAC.map((s) => s.replaceAll('this Mac', 'Alpha box').replaceAll('This Mac', 'Alpha box').replace('any Mac', 'any computer')))
    // The switch back (or the window moved to that machine): the next answer names none, and the words are the platform's.
    noteServerPlatform({ platform: 'darwin' })
    expect(sentences()).toEqual(MAC)
  })

  it('a pane\'s sentence is read when shown, so Find a setting matches the words on screen', () => {
    expect(corePaneFilterEntry('devices-wifi').descriptions?.[0]).toBe(MAC[12])
    noteServerPlatform({ platform: 'linux', role: 'leader' })
    expect(corePaneFilterEntry('devices-wifi').descriptions?.[0]).toMatch(/^This computer's own address/)
  })
})
