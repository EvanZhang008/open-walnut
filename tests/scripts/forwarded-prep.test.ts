/**
 * The rehearsal's `forwarded` scenario makes the machine that does not lead a lasting host of the leader before it
 * sends anything over that machine's relay socket (scripts/leader-switch/forwarded-prep.ts). Under `--only` it once
 * made one switch, which left A as B's host in the one-box world, where A's host row turns its server off: B took the
 * switch's host service down 11 s after the commit and six checks failed on connect ENOENT.
 */
import { describe, expect, it } from 'vitest'
import { forwardedPrepSwitches, keepsHostService } from '../../scripts/leader-switch/forwarded-prep.js'

// Rows with A's and H's servers off and B's left to the default (the one-box world's until 2026-11-30, remote-world.ts).
const oneBox = { 'machine-a': { server: { enabled: false } }, 'machine-b': {}, 'machine-h': { server: { enabled: false } } }

describe('the switches forwarded makes first', () => {
  it('a row whose server switch is off keeps no host service; a row with none set, or on, does', () => {
    expect(keepsHostService(oneBox, 'machine-a')).toBe(false)
    expect(keepsHostService(oneBox, 'machine-b')).toBe(true)
    expect(keepsHostService({ 'machine-b': { server: { enabled: true } } }, 'machine-b')).toBe(true)
    expect(keepsHostService(undefined, 'machine-a')).toBe(true)
  })

  it('under --only (A leads, B no host yet) it switches twice, so B ends as the host, as the full run main leaves it', () => {
    expect(forwardedPrepSwitches({ hosts: oneBox, leader: 'machine-a', other: 'machine-b', otherServesRelay: false })).toBe(2)
  })

  it('after main (A leads, B serves the relay) it switches none', () => {
    expect(forwardedPrepSwitches({ hosts: oneBox, leader: 'machine-a', other: 'machine-b', otherServesRelay: true })).toBe(0)
  })

  it('with B leading it switches once, to A, and B becomes the host; a socket A still has from a switch just made counts for nothing', () => {
    expect(forwardedPrepSwitches({ hosts: oneBox, leader: 'machine-b', other: 'machine-a', otherServesRelay: false })).toBe(1)
    expect(forwardedPrepSwitches({ hosts: oneBox, leader: 'machine-b', other: 'machine-a', otherServesRelay: true })).toBe(1)
  })

  it('when neither machine may keep a host service, no switch makes one', () => {
    const off = { 'machine-a': { server: { enabled: false } }, 'machine-b': { server: { enabled: false } } }
    expect(forwardedPrepSwitches({ hosts: off, leader: 'machine-a', other: 'machine-b', otherServesRelay: false })).toBeNull()
  })
})
