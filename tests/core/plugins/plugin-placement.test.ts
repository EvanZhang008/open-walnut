/**
 * Where a plugin's backend belongs (src/core/plugins/plugin-placement.ts) and what it needs of the
 * machine (src/core/plugins/plugin-requires.ts, the manifest's `requires`): the person's choice
 * when the machine has every word, the leader by default, the machine that led before a switch for
 * a plugin the new leader cannot run, the one machine that fits, and never a guess between two
 * Macs. The manifest loader and the plugin CLI's validate drop the same bad words.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { placePlugin, type PlacementHost } from '../../../src/core/plugins/plugin-placement.js'
import { MAX_REQUIRES, missingRequires, parseManifestRequires } from '../../../src/core/plugins/plugin-requires.js'
import { validatePlugin } from '../../../packages/plugin-cli/src/manifest.js'

const linuxLeader: PlacementHost = { host: '__local__', local: true, tags: ['always-on', 'cloud', 'linux', 'docker'] }
const mac: PlacementHost = { host: 'evans-mac', label: 'Evan\'s Mac', local: false, tags: ['local', 'macos', 'ios'] }
const otherMac: PlacementHost = { host: 'family-mac', local: false, tags: ['local', 'macos', 'always-on'] }
const box: PlacementHost = { host: 'olddev', local: false, tags: ['always-on', 'cloud', 'linux'] }
const calendar = { id: 'calendar', requires: ['macos'] }
const mail = { id: 'mail' }

describe('the words a plugin requires', () => {
  it('keeps capability words, lower-cased and once each; drops the rest with a reason', () => {
    expect(parseManifestRequires(['macOS', 'macos', 'always-on', 'mcp:slack'])).toEqual({ requires: ['macos', 'always-on', 'mcp:slack'], dropped: [] })
    const bad = parseManifestRequires(['macos', 'two words', 7])
    expect(bad.requires).toEqual(['macos'])
    expect(bad.dropped).toHaveLength(2)
    expect(parseManifestRequires('macos').dropped[0]).toMatch(/must be a list/)
    expect(parseManifestRequires(undefined)).toEqual({ dropped: [] })
    const many = parseManifestRequires(Array.from({ length: MAX_REQUIRES + 2 }, (_, i) => `w${i}`))
    expect(many.requires).toHaveLength(MAX_REQUIRES)
    expect(many.dropped[0]).toMatch(/at most/)
  })
  it('a machine lacks the words its tags do not have', () => {
    expect(missingRequires(['macos', 'ios'], mac.tags)).toEqual([])
    expect(missingRequires(['macos'], linuxLeader.tags)).toEqual(['macos'])
    expect(missingRequires(undefined, [])).toEqual([])
  })
  it('the plugin CLI\'s validate reports the words the host would drop', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'requires-validate-'))
    try {
      const write = (requires: unknown) => fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ id: 'demo', name: 'Demo', apiVersion: 1, engines: { walnut: '>=0.5.0' }, web: 'web.js', requires }))
      await write(['macos'])
      expect((await validatePlugin(dir)).errors).toEqual([])
      await write(['macos', 'not a word'])
      expect((await validatePlugin(dir)).errors.join('\n')).toContain('manifest.requires: "not a word" is not a capability word')
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})

describe('where a plugin\'s backend belongs', () => {
  it('a plugin that needs nothing runs on the leader, and the person may choose any machine', () => {
    const p = placePlugin(mail, undefined, [linuxLeader, mac, box])
    expect(p).toMatchObject({ placeOn: '__local__', state: 'placed', choosable: true })
    expect(placePlugin(mail, 'olddev', [linuxLeader, mac, box])).toMatchObject({ placeOn: 'olddev', state: 'placed' })
    expect(placePlugin(mail, '__local__', [linuxLeader, mac])).toMatchObject({ placeOn: '__local__', chosen: null })
  })
  it('a Mac-only plugin on a Linux leader runs on the machine that led before the switch', () => {
    const p = placePlugin(calendar, undefined, [linuxLeader, mac, otherMac], { formerLeader: 'evans-mac' })
    expect(p).toMatchObject({ placeOn: 'evans-mac', state: 'placed', fits: ['evans-mac', 'family-mac'] })
    expect(p.why).toContain('where Walnut ran before the switch')
  })
  it('the one machine that fits is offered, never taken by itself (it may be another person\'s Mac)', () => {
    const p = placePlugin(calendar, undefined, [linuxLeader, otherMac, box])
    expect(p).toMatchObject({ placeOn: null, state: 'choose', choosable: true, fits: ['family-mac'], missingHere: ['macos'] })
    expect(p.why).toContain('this machine lacks macos, and only family-mac has it: choose it to run there')
  })
  it('never guesses between two machines that fit: it asks which', () => {
    const p = placePlugin(calendar, undefined, [linuxLeader, mac, otherMac])
    expect(p).toMatchObject({ placeOn: null, state: 'choose', choosable: true })
    expect(p.why).toMatch(/choose which one/)
  })
  it('a choice that lacks a word places it nowhere and says why, never on a machine the person did not pick', () => {
    const p = placePlugin(calendar, 'olddev', [linuxLeader, mac, box])
    expect(p).toMatchObject({ placeOn: null, state: 'misfit', chosen: 'olddev' })
    expect(p.why).toContain('has no macos')
    expect(placePlugin(calendar, 'gone-box', [linuxLeader, mac]).why).toContain('is not one of Walnut\'s machines')
  })
  it('a machine that has not reported its system yet does not fit, and the reason says so', () => {
    const fresh: PlacementHost = { host: 'new-mac', local: false, tags: ['local'], unknown: ['system'] }
    const p = placePlugin(calendar, 'new-mac', [linuxLeader, fresh])
    expect(p.state).toBe('misfit')
    expect(p.why).toContain('has not reported macos yet')
    expect(placePlugin(calendar, undefined, [linuxLeader, fresh])).toMatchObject({ state: 'none', placeOn: null })
    // Nothing read yet ('*'): no word is a lack, whatever it is (ios, docker, an MCP server).
    expect(placePlugin({ id: 'x', requires: ['ios', 'docker', 'mcp:docs'] }, undefined, [{ ...linuxLeader, tags: [], unknown: ['*'] }]).missingHere).toEqual([])
    // One known lack and one not reported: the reason names only the known one.
    const mixed = placePlugin({ id: 'x', requires: ['macos', 'ios'] }, undefined, [{ ...linuxLeader, unknown: ['ios'] }, mac], { formerLeader: 'evans-mac' })
    expect(mixed.why).toContain('this machine lacks macos:')
    // This server's own machine not reported yet: it is not said to lack the word.
    expect(placePlugin(calendar, undefined, [{ ...linuxLeader, tags: [], unknown: ['system'] }]).missingHere).toEqual([])
  })
  it('on a Mac leader (today) a Mac-only plugin runs where it always did', () => {
    const macLeader: PlacementHost = { host: '__local__', local: true, tags: ['local', 'macos', 'ios'] }
    expect(placePlugin(calendar, undefined, [macLeader, box, otherMac])).toMatchObject({ placeOn: '__local__', state: 'placed' })
  })
})
