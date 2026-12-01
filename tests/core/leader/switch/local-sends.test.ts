/**
 * The solo send ledger (src/core/leader/switch/local-sends.ts): how a leader with no leader switch counts the
 * sends of a plugin placed on another machine, with the permit runtime's interface and OpBook's meaning. Real files
 * in a temp home; nothing is mocked but the Walnut Health item the ledger would raise.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SoloSendLedger, readSoloLedger, soloLedgerFile } from '../../../../src/core/leader/switch/local-sends.js'
import { isPermitRefusal, knownOpState } from '../../../../src/core/leader/switch/doors.js'

let home = ''
let told: string[][] = []
const OP = 'plugin-backend:acme:k1'
const opened: SoloSendLedger[] = []
const open = async (more: { now?: () => number } = {}) => {
  const l = await SoloSendLedger.open(home, { onUnknown: (ids) => { told.push(ids) }, ...more })
  opened.push(l)
  return l
}
const onDisk = () => JSON.parse(fs.readFileSync(soloLedgerFile(home), 'utf8')) as { version: number; ops: Array<{ id: string; state: string }> }

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-send-ledger-'))
  told = []
})
afterEach(async () => {
  // A report's write may still be queued: let it end before the folder goes.
  for (const l of opened.splice(0)) await l.settled()
  fs.rmSync(home, { recursive: true, force: true })
})

describe('a send is counted once', () => {
  it('begin writes sending durably before it returns, a retry after a lost answer reads sending and is refused', async () => {
    const l = await open()
    expect(l.sendStatus(OP)).toBe('free')
    await l.beginSend('plugin-fetch', OP)
    // The file already says so when begin returns: the send is made only after this.
    expect(onDisk().ops).toEqual([expect.objectContaining({ id: OP, state: 'sending' })])
    expect(l.sendStatus(OP)).toBe('sending')
    const err = await l.beginSend('plugin-fetch', OP).catch((e: unknown) => e)
    expect(isPermitRefusal(err)).toBe(true)
    expect(knownOpState(err)).toBe('sending')
    l.reportSend(OP, 'sent')
    expect(l.sendStatus(OP)).toBe('sent')
    await l.settled()
    expect(onDisk().ops[0]).toMatchObject({ id: OP, state: 'sent' })
  })

  it('one op id is begun once: a second begin is refused whatever became of the first, also under two at once', async () => {
    const l = await open()
    const both = await Promise.allSettled([l.beginSend('plugin-fetch', OP), l.beginSend('plugin-fetch', OP)])
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    l.reportSend(OP, 'not-sent')
    expect(knownOpState(await l.beginSend('plugin-fetch', OP).catch((e: unknown) => e))).toBe('not-sent')
  })

  it('sent is final: a later not-sent changes nothing, in memory and on disk', async () => {
    const l = await open()
    await l.beginSend('plugin-fetch', OP)
    l.reportSend(OP, 'sent')
    l.reportSend(OP, 'not-sent')
    l.reportSend(OP, 'unknown')
    expect(l.sendStatus(OP)).toBe('sent')
    await l.settled()
    expect(onDisk().ops[0]!.state).toBe('sent')
    expect(told).toEqual([])
  })

  it('a not-sent is settled by a later sent (what really left wins)', async () => {
    const l = await open()
    await l.beginSend('plugin-fetch', OP)
    l.reportSend(OP, 'not-sent')
    l.reportSend(OP, 'sent')
    expect(l.sendStatus(OP)).toBe('sent')
  })

  it('a report of unknown lists the op at once and never sends it again', async () => {
    const l = await open()
    await l.beginSend('plugin-fetch', OP)
    l.reportSend(OP, 'unknown')
    expect(l.sendStatus(OP)).toBe('unknown')
    expect(l.unresolved().map((e) => e.id)).toEqual([OP])
    await vi.waitFor(() => expect(told).toEqual([[OP]]))
    expect(knownOpState(await l.beginSend('plugin-fetch', OP).catch((e: unknown) => e))).toBe('unknown')
  })
})

describe('after a restart', () => {
  it('an op begun with no outcome is unknown: never sent again, told to the person, and stays so', async () => {
    const first = await open()
    await first.beginSend('plugin-fetch', OP)
    await first.beginSend('plugin-fetch', 'plugin-backend:acme:k2')
    first.reportSend('plugin-backend:acme:k2', 'sent')
    await first.settled()
    // The process is gone (a crash between the begin and the send); a new one opens the same home.
    const again = await open()
    expect(again.sendStatus(OP)).toBe('unknown')
    expect(again.sendStatus('plugin-backend:acme:k2')).toBe('sent')
    expect(again.unresolved().map((e) => e.id)).toEqual([OP])
    expect(told).toEqual([[OP]])
    expect(knownOpState(await again.beginSend('plugin-fetch', OP).catch((e: unknown) => e))).toBe('unknown')
    expect(knownOpState(await again.beginSend('plugin-fetch', 'plugin-backend:acme:k2').catch((e: unknown) => e))).toBe('sent')
    // Written back as unknown, so a third start reads the same and does not tell again from a file that still says sending.
    expect(onDisk().ops.find((o) => o.id === OP)!.state).toBe('unknown')
    const third = await open()
    expect(third.sendStatus(OP)).toBe('unknown')
    expect(told).toEqual([[OP]])
  })

  it('an outcome kept past 30 days is dropped on the next write; one with no outcome never is', async () => {
    let now = Date.parse('2026-01-01T00:00:00Z')
    const l = await open({ now: () => now })
    await l.beginSend('plugin-fetch', 'plugin-backend:acme:old-sent')
    l.reportSend('plugin-backend:acme:old-sent', 'sent')
    await l.beginSend('plugin-fetch', 'plugin-backend:acme:old-unknown')
    l.reportSend('plugin-backend:acme:old-unknown', 'unknown')
    now += 31 * 24 * 3_600_000
    await l.beginSend('plugin-fetch', 'plugin-backend:acme:new')
    expect(onDisk().ops.map((o) => o.id)).toEqual(['plugin-backend:acme:new', 'plugin-backend:acme:old-unknown'])
  })

  it('an outcome the permit kept in the data (a switch set up, then taken away) stands over the ledger', async () => {
    fs.mkdirSync(path.join(home, 'cache'), { recursive: true })
    fs.writeFileSync(path.join(home, 'cache', 'leader-op-outcomes.json'), JSON.stringify([
      { id: OP, state: 'sent', by: 'machine-a', at: new Date().toISOString() },
      { id: 'leader-own:not-a-plugin-send', state: 'sent', by: 'machine-a', at: new Date().toISOString() },
    ]))
    const l = await open()
    expect(l.sendStatus(OP)).toBe('sent')
    expect(l.sendStatus('leader-own:not-a-plugin-send')).toBe('free')
  })
})

describe('the file', () => {
  it('is written whole through a temp file and a rename: no temp file is left, mode 0600', async () => {
    const l = await open()
    await l.beginSend('plugin-fetch', OP)
    expect(fs.readdirSync(path.join(home, 'cache'))).toEqual(['solo-send-ledger.json'])
    expect(fs.statSync(soloLedgerFile(home)).mode & 0o777).toBe(0o600)
  })

  it('a file that does not parse is moved aside and logged, never read as "nothing was sent" in silence', async () => {
    fs.mkdirSync(path.join(home, 'cache'), { recursive: true })
    fs.writeFileSync(soloLedgerFile(home), '{"version":1,"ops":[{"id":')
    expect(await readSoloLedger(home)).toEqual([])
    const names = fs.readdirSync(path.join(home, 'cache'))
    expect(names.some((n) => /^solo-send-ledger\.json\.corrupt-\d+$/.test(n))).toBe(true)
    expect(names).not.toContain('solo-send-ledger.json')
    // The ledger goes on from empty and writes a good file again.
    const l = await open()
    await l.beginSend('plugin-fetch', OP)
    expect(onDisk().ops).toHaveLength(1)
  })

  it('a begin whose file cannot be written is refused, nothing was sent, and the id may be begun again', async () => {
    const l = await open()
    // A directory where the file goes: the rename fails.
    fs.mkdirSync(soloLedgerFile(home), { recursive: true })
    const err = await l.beginSend('plugin-fetch', OP).catch((e: unknown) => e)
    expect(isPermitRefusal(err)).toBe(true)
    expect(knownOpState(err)).toBeNull()
    expect((err as Error).message).toMatch(/could not be written/)
    expect(l.sendStatus(OP)).toBe('free')
    fs.rmSync(soloLedgerFile(home), { recursive: true })
    await l.beginSend('plugin-fetch', OP)
    expect(l.sendStatus(OP)).toBe('sending')
  })

  it('an empty home opens with no file written: nothing is written for a Walnut that places no plugin', async () => {
    const l = await open()
    l.reportSend(OP, 'unknown')
    expect(fs.existsSync(path.join(home, 'cache'))).toBe(false)
    expect(l.sendStatus(OP)).toBe('free')
  })
})
