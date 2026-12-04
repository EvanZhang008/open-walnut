/**
 * The server machine's words in Settings > Remote Hosts' folded parts (web/src/utils/host-display-label.ts): after a
 * leader switch, a window that is not on the server's machine names it by GET /api/config `serverMachine` (its name,
 * src/web/server-machine.ts). Without it (the experiment off, the Mac leading as always, a window on that machine)
 * every sentence reads as before, byte for byte. Machine names are neutral stand-ins.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/components/common/AgentText', () => ({ AgentText: () => null }))
import { getServerMachine, getServerPlatform, localHostLabel, localHostWords, mainMachineWords, noteServerPlatform, serverMachineOr, serverWordsKey, subscribeServerPlatform } from '../../web/src/utils/host-display-label'
import { describeHostServer } from '../../web/src/components/settings/sections/host-servers-status'
import { refusedText } from '../../web/src/components/settings/sections/replica-removal-status'
import { readBackWords } from '../../web/src/components/settings/sections/leader/standby-part-model'
import { localMachineName } from '../../web/src/components/settings/sections/host-fleet-model'

afterEach(() => noteServerPlatform({ platform: 'darwin' }))

/** One sentence from each folded part: Walnut and tunnel, Removals to confirm, the standby copy, the row's name. */
function sentences(): string[] {
  return [
    describeHostServer({ settings: { enabled: true }, view: { phase: 'running', server: { route: { kind: 'leader' } } } } as never, 0).text,
    describeHostServer({ settings: { enabled: false } } as never, 0).text,
    refusedText('notes', { entries: 80, local: 80, removing: 3 } as never),
    readBackWords({ code: 'ahead' }, 'Beta box'),
    localMachineName({ capabilities: { os: 'macos' } } as never),
    localHostLabel(), localHostWords(), mainMachineWords(), serverMachineOr('this computer'),
  ]
}

const MAC = [
  'Running. A browser there reaches this Mac.',
  'Keeps a Walnut on this host that opens in a browser through its own tunnel, also while this Mac sleeps.',
  'This Mac has 80 notes now, and the copy there would drop 3 of its 80. Walnut kept them there, in case this Mac lost them by mistake. If you removed them on purpose, remove them there too.',
  "Beta box's last check is dated ahead of this computer's clock",
  'This Mac',
  'This Mac', 'this Mac', 'your Mac', 'this computer',
]

describe('the server machine\'s words', () => {
  it('a Mac leading as always: every sentence as it was', () => {
    expect(getServerMachine()).toBeNull()
    expect(sentences()).toEqual(MAC)
  })

  it('after a switch, for a window elsewhere: the machine\'s name, in each part', () => {
    noteServerPlatform({ platform: 'linux', serverMachine: ' Alpha box ' })
    expect(getServerMachine()).toBe('Alpha box')
    expect(sentences()).toEqual([
      'Running. A browser there reaches Alpha box.',
      'Keeps a Walnut on this host that opens in a browser through its own tunnel, also while Alpha box sleeps.',
      'Alpha box has 80 notes now, and the copy there would drop 3 of its 80. Walnut kept them there, in case Alpha box lost them by mistake. If you removed them on purpose, remove them there too.',
      "Beta box's last check is dated ahead of Alpha box's clock",
      'Alpha box',
      'Alpha box', 'Alpha box', 'Alpha box', 'Alpha box',
    ])
  })

  it('an answer without the name (the switch back, the window on that machine) puts the words back, and tells the page', () => {
    const seen: number[] = []
    const off = subscribeServerPlatform(() => seen.push(1))
    try {
      noteServerPlatform({ platform: 'darwin', serverMachine: 'Alpha box' })
      noteServerPlatform({ platform: 'darwin', serverMachine: 'Alpha box' })
      noteServerPlatform({ platform: 'darwin' })
      expect(seen).toHaveLength(2)
    } finally { off() }
    expect(sentences()).toEqual(MAC)
    // The subscription's snapshot (useServerPlatform) changes with the name alone, and is the platform without one.
    expect(serverWordsKey()).toBe('darwin')
    noteServerPlatform({ platform: 'darwin', serverMachine: 'Alpha box' })
    expect(serverWordsKey()).not.toBe('darwin')
    expect(getServerPlatform()).toBe('darwin')
    noteServerPlatform({ platform: 'darwin' })
    expect(serverWordsKey()).toBe('darwin')
    // A blank or non-text name is no name.
    noteServerPlatform({ platform: 'darwin', serverMachine: '   ' })
    noteServerPlatform({ platform: 'darwin', serverMachine: 7 })
    expect(sentences()).toEqual(MAC)
  })
})
