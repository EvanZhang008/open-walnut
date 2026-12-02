/**
 * The leader's record of which machines ask before they start a plugin again (src/core/plugins/backend-record.ts `asks`):
 * kept on each plugin named to that machine, read back after a restart, taken off when a report says otherwise, and kept
 * through the record's other writes. A record an older Walnut wrote (no `asks`) knows no machine that asks. Temp homes only.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  _forgetBackendRecordForTesting, backendHostAsked, backendRecordFile, backendRecordOf, noteBackendHeld, noteBackendHostAsks,
  noteBackendNamed, noteBackendWroteSecret,
} from '../../../src/core/plugins/backend-record.js'

let home: string
beforeEach(() => { _forgetBackendRecordForTesting(); home = fs.mkdtempSync(path.join(os.tmpdir(), 'record-asks-')) })
afterEach(() => { _forgetBackendRecordForTesting(); fs.rmSync(home, { recursive: true, force: true }) })

describe('the record of machines that ask first', () => {
  it('kept on the plugins named to that machine only, and read back after a restart', () => {
    noteBackendNamed('p', 'h', home)
    noteBackendNamed('q', 'other', home)
    noteBackendHostAsks('h', true, home)
    expect(backendRecordOf('p', home)?.asks).toEqual(['h'])
    expect(backendRecordOf('q', home)?.asks).toBeUndefined()
    _forgetBackendRecordForTesting()
    expect(backendHostAsked('h', home)).toBe(true)
    expect(backendHostAsked('other', home)).toBe(false)
  })

  it('a report that does not say it takes it off every plugin', () => {
    noteBackendNamed('p', 'h', home)
    noteBackendNamed('q', 'h', home)
    noteBackendHostAsks('h', true, home)
    noteBackendHostAsks('h', false, home)
    _forgetBackendRecordForTesting()
    expect(backendHostAsked('h', home)).toBe(false)
    expect(backendRecordOf('p', home)).not.toHaveProperty('asks')
  })

  it('kept through a hold and a credential written there', () => {
    noteBackendNamed('p', 'h', home)
    noteBackendHostAsks('h', true, home)
    noteBackendHeld('p', 'h2', home)
    expect(backendRecordOf('p', home)?.asks).toEqual(['h'])
    noteBackendWroteSecret('p', 'h2', home)
    expect(backendRecordOf('p', home)?.asks).toEqual(['h'])
  })

  it('a record from before (no asks field) knows none; nothing is written when nothing changes', () => {
    fs.mkdirSync(path.dirname(backendRecordFile(home)), { recursive: true })
    fs.writeFileSync(backendRecordFile(home), JSON.stringify({ p: { host: 'h', heldAt: '2026-12-01T00:00:00.000Z', named: ['h'] } }))
    expect(backendHostAsked('h', home)).toBe(false)
    const before = fs.statSync(backendRecordFile(home)).mtimeMs
    noteBackendHostAsks('h', false, home)
    expect(fs.statSync(backendRecordFile(home)).mtimeMs).toBe(before)
  })
})
