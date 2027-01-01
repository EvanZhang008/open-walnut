/**
 * Settings > Remote Hosts, round 4 (2026-11-04 review), the parts with no DOM:
 *  - a host's own settings live in its Details under "This host": a grant's line names no host
 *    (it is that host's part), and Walnut on the host that stopped or runs an older build counts
 *    in the page's one "need a look" (hostServerLook);
 *  - Secrets > Add refuses an empty Save at its first field, in field order (secretRefusal);
 *  - the network map colours a node as its row says it (topoKind): a host off is off whatever an
 *    old reading said;
 *  - round 5 (2026-11-05 review): This Mac keeps every secret either way, so its switch's words
 *    (copyLine, copiesLine) are about its sessions, never a copy or a send; other hosts keep theirs.
 */
import { describe, expect, it } from 'vitest'
import { copyLine, grantSummary } from '../../web/src/components/settings/sections/HostThisPart'
import { hostServerLook, hostServerLookWords, unknownMarks } from '../../web/src/components/settings/sections/host-settings-data'
import { copiesLine, secretRefusal } from '../../web/src/components/settings/sections/SecretsGroup'
import type { FleetSecret } from '../../web/src/api/secrets'
import { topoKind } from '../../web/src/components/settings/sections/HostFleetTopology'
import type { HostServerEntry } from '../../web/src/components/settings/sections/host-servers-status'
import type { RowReport } from '../../web/src/components/settings/sections/host-row-model'

const T = Date.UTC(2026, 10, 4, 12)

describe('grantSummary: a grant in its host\'s part', () => {
  it('says when and what it ran, never the host again', () => {
    const g = { id: 'g1', taskId: 't1', taskTitle: 'Build', host: 'devbox', grantedAt: T, via: 'letter' as const, runs: 3, lastRunAt: T, lastCommand: 'make test' }
    const line = grantSummary(g)
    expect(line).toMatch(/^Allowed .*; 3 uses, last .*: make test$/)
    expect(line).not.toContain('devbox')
    expect(grantSummary({ ...g, via: 'own-host', runs: 0 })).toMatch(/^Allowed \(it runs on one of your hosts\) .*; not used yet$/)
  })
})

describe('hostServerLook: Walnut on a host counts in the one count', () => {
  const entry = (phase: string, over: Partial<HostServerEntry['settings']> = {}, notice?: string): HostServerEntry => ({
    hostKey: 'devbox', label: 'Dev box',
    settings: { enabled: true, expose: { enabled: false, provider: null, options: {} }, ...over },
    view: { hostKey: 'devbox', enabled: true, phase: phase as never, since: 0, ...(notice ? { notice } : {}) },
  })
  it('an error, an older build or a refused write needs a look; running, setting up or off does not', () => {
    expect(hostServerLook(entry('error'), false)).toBe(true)
    expect(hostServerLook(entry('running', {}, 'It runs 0.6.20; this Mac runs 0.6.25.'), false)).toBe(true)
    expect(hostServerLook(entry('running'), true)).toBe(true)
    expect(hostServerLook(entry('running'), false)).toBe(false)
    expect(hostServerLook(entry('starting'), false)).toBe(false)
    expect(hostServerLook(entry('error', { enabled: false }), true)).toBe(false)
    // A host on by default that cannot run one well (memory, disk, no build) is nothing to fix.
    expect(hostServerLook(entry('not-eligible', { chosenBy: 'default' }), false)).toBe(false)
  })
  // 2026-11-05 review: the row said only "Walnut on this host needs a look: see Details", never what.
  it('the row says what needs a look, and where its fix is', () => {
    const where = 'The fix is under This host, in Details.'
    expect(hostServerLookWords(entry('running', {}, 'It runs 0.6.20; this Mac runs 0.6.25.'))).toBe(`Walnut on this host: It runs 0.6.20; this Mac runs 0.6.25. ${where}`)
    expect(hostServerLookWords(entry('running'), 'The host did not answer.')).toBe(`Walnut on this host: The host did not answer. ${where}`)
    expect(hostServerLookWords({ ...entry('error'), view: { ...entry('error').view!, message: 'port 4100 is taken' } as never })).toBe(`Walnut on this host stopped: port 4100 is taken. ${where}`)
    expect(hostServerLookWords(entry('error'))).toBe(`Walnut on this host stopped. ${where}`)
    expect(hostServerLookWords(entry('running', { expose: { enabled: true, provider: null, options: {} } }))).toBe(`Walnut on this host cannot be opened from anywhere: its tunnel is down. ${where}`)
  })
})

describe('secretRefusal: an empty Save says what is missing, at its field', () => {
  const none = () => false
  const empty = { name: '', value: '', sessions: false, env: '' }
  it('the first field in order, with words a person reads', () => {
    expect(secretRefusal(empty, true, none)).toEqual({ field: 'name', text: 'Give it a name, like github-read.' })
    expect(secretRefusal({ ...empty, name: 'GitHub Read' }, true, none)?.field).toBe('name')
    expect(secretRefusal({ ...empty, name: 'github-read' }, true, none)).toEqual({ field: 'value', text: 'Paste the value.' })
    expect(secretRefusal({ ...empty, name: 'github-read' }, true, (n) => n === 'github-read')?.text).toMatch(/already exists/)
    expect(secretRefusal({ name: 'github-read', value: 'x', sessions: true, env: '' }, true, none)?.field).toBe('env')
    expect(secretRefusal({ name: 'github-read', value: 'x', sessions: true, env: 'GH_TOKEN' }, true, none)).toBeNull()
  })
  it('a rotate keeps the value optional', () => {
    expect(secretRefusal({ name: 'github-read', value: '', sessions: false, env: '' }, false, () => true)).toBeNull()
  })
})

describe('topoKind: a node as its row says it', () => {
  const row = (over: Partial<RowReport>): RowReport => ({ key: 'k', host: 'h', name: 'H', counted: true, online: true, off: false, needsLook: false, local: false, via: 'ssh', rttMs: 38, sessions: null, spendUsd: null, sub: '', ...over })
  it('off, not connected, needs a look, or fine', () => {
    expect(topoKind(row({ off: true, online: true }))).toBe('off')
    expect(topoKind(row({ online: false }))).toBe('failed')
    expect(topoKind(row({ needsLook: true }))).toBe('warn')
    expect(topoKind(row({}))).toBe('connected')
    expect(topoKind(row({ local: true, online: false }))).toBe('connected')
  })
})

describe('copyLine: where a secret stands on one host, in that host\'s words', () => {
  const at = T
  const states = (local: boolean) => ({
    on: copyLine({ version: 2, at }, 2, true, local),
    off: copyLine(undefined, 2, false, local),
    turningOn: copyLine(undefined, 2, true, local),
    turningOff: copyLine({ version: 2, at }, 2, false, local),
    failedOn: copyLine({ version: null, at, error: 'the helper did not answer' }, 2, true, local),
    stuckOff: copyLine({ version: 2, at, error: 'the helper did not answer' }, 2, false, local),
    savingOn: copyLine(undefined, 2, false, local, true),
    savingOff: copyLine({ version: 2, at }, 2, true, local, true),
  })
  it('this Mac: its sessions get it or not, never a copy or a send', () => {
    const s = states(true)
    expect(s).toEqual({
      on: 'Sessions here get it.',
      off: 'Not given to sessions here.',
      turningOn: 'Turning on...',
      turningOff: 'Turning off...',
      failedOn: 'Not given to sessions here yet: the helper did not answer',
      stuckOff: 'Sessions here still get it: it could not be taken back (the helper did not answer).',
      savingOn: 'Turning on...',
      savingOff: 'Turning off...',
    })
    for (const line of Object.values(s)) expect(line).not.toMatch(/cop(y|ied)|send/i)
  })
  it('another host: its copy, sent and removed', () => {
    expect(states(false)).toEqual({
      on: 'Copied here.',
      off: 'Not copied here.',
      turningOn: 'Sending it here...',
      turningOff: 'Removing it here...',
      failedOn: 'Not copied yet: the helper did not answer',
      stuckOff: 'Still here: removed once it connects (the helper did not answer).',
      savingOn: 'Sending it here...',
      savingOff: 'Removing it here...',
    })
  })
  it('an older copy is not the current one', () => {
    expect(copyLine({ version: 1, at }, 2, true, true)).toBe('Turning on...')
    expect(copyLine({ version: 1, at }, 2, true, false)).toBe('Sending it here...')
  })
})

describe('copiesLine: the secrets list says This Mac in session words', () => {
  const label = (h: string) => (h === '__local__' ? 'This Mac' : h === 'devbox' ? 'Alpha box' : h)
  const secret = (over: Partial<FleetSecret>): FleetSecret => ({ name: 'github-read', hosts: [], version: 2, copies: {}, createdAt: T, updatedAt: T, ...over } as FleetSecret)
  it('given, turning on, refused, still given, turning off', () => {
    expect(copiesLine(secret({ hosts: ['__local__', 'devbox'], copies: { __local__: { version: 2, at: T }, devbox: { version: 2, at: T } } }), label))
      .toBe('This Mac: given to its sessions; Alpha box: copied')
    expect(copiesLine(secret({ hosts: ['__local__'] }), label)).toBe('This Mac: turning on')
    expect(copiesLine(secret({ hosts: ['__local__'], copies: { __local__: { version: null, at: T, error: 'no answer' } } }), label)).toBe('This Mac: not given to its sessions yet (no answer)')
    expect(copiesLine(secret({ copies: { __local__: { version: 2, at: T, error: 'no answer' } } }), label)).toBe('This Mac: its sessions still get it (no answer)')
    expect(copiesLine(secret({ copies: { __local__: { version: 2, at: T } } }), label)).toBe('This Mac: turning off')
    expect(copiesLine(secret({ copies: { __local__: { version: null, at: T } } }), label)).toBe('Kept on this Mac only: no session gets it until you tick a host')
  })
})

describe('unknownMarks: a mark of a shared machine that names no machine here', () => {
  const hosts = { devbox: { hostname: 'devbox.example.test' } }
  it('is said beside the hosts; one that names a host, this machine or the cloud box is not', () => {
    expect(unknownMarks({ devbx: true, 'gardener@devbox.example.test': true, devbox: true, __local__: true, __cloudbox__: true }, hosts)).toEqual(['devbx', 'gardener@devbox.example.test'])
    expect(unknownMarks(undefined, hosts)).toEqual([])
    expect(unknownMarks({ devbox: true }, undefined)).toEqual(['devbox'])
  })
})
