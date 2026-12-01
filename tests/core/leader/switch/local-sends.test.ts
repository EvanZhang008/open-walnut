/**
 * The solo send ledger (src/core/leader/switch/local-sends.ts): how a leader with no leader switch counts the
 * sends of a plugin placed on another machine, with the permit runtime's interface and OpBook's meaning. Real files
 * in a temp home; nothing is mocked but the Walnut Health items the ledger would raise (collected here).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SoloSendLedger, soloLedgerFile, type SoloOp } from '../../../../src/core/leader/switch/local-sends.js'
import { scrapeOpIds } from '../../../../src/core/leader/switch/local-sends-file.js'
import { isPermitRefusal, knownOpState } from '../../../../src/core/leader/switch/doors.js'

let home = ''
let told: SoloOp[][] = []
const OP = 'plugin-backend:acme:k1'
const OP2 = 'plugin-backend:acme:k2'
const cache = () => path.join(home, 'cache')
const opened: SoloSendLedger[] = []
const open = async (more: { now?: () => number } = {}) => {
  const l = await SoloSendLedger.open(home, { onUnknown: (ops) => { told.push(ops) }, ...more })
  opened.push(l)
  return l
}
const onDisk = () => JSON.parse(fs.readFileSync(soloLedgerFile(home), 'utf8')) as { version: number; ops: Array<{ id: string; state: string }>; resets?: Array<{ by: string; at: string }> }
const asides = () => fs.readdirSync(cache()).filter((n) => /\.corrupt-\d+$/.test(n))
const ids = (l: SoloSendLedger) => l.entries().map((o) => `${o.id}=${o.state}`).sort()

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

  it('a report of unknown lists the op at once and never sends it again; a plugin other than Mail is told to the person, Mail (its own words) is not', async () => {
    const l = await open()
    await l.beginSend('plugin-fetch', OP, { pluginId: 'acme', host: 'home-pc' })
    await l.beginSend('plugin-fetch', 'mail:draft-1:2', { pluginId: 'mail', host: 'home-pc' })
    l.reportSend(OP, 'unknown')
    l.reportSend('mail:draft-1:2', 'unknown')
    expect(l.sendStatus(OP)).toBe('unknown')
    expect(l.unresolved().map((e) => e.id).sort()).toEqual([OP, 'mail:draft-1:2'].sort())
    await vi.waitFor(() => expect(told.flat().map((o) => o.id)).toEqual([OP]))
    expect(knownOpState(await l.beginSend('plugin-fetch', OP).catch((e: unknown) => e))).toBe('unknown')
  })
})

describe('after a restart', () => {
  it('an op begun with no outcome is unknown: never sent again, told to the person with its plugin and machine, and stays so', async () => {
    const first = await open()
    await first.beginSend('plugin-fetch', OP, { pluginId: 'acme', host: 'home-pc' })
    await first.beginSend('plugin-fetch', OP2)
    first.reportSend(OP2, 'sent')
    await first.settled()
    // The process is gone (a crash between the begin and the send); a new one opens the same home.
    const again = await open()
    expect(again.sendStatus(OP)).toBe('unknown')
    expect(again.sendStatus(OP2)).toBe('sent')
    expect(again.unresolved().map((e) => e.id)).toEqual([OP])
    expect(told).toEqual([[expect.objectContaining({ id: OP, plugin: 'acme', host: 'home-pc' })]])
    expect(knownOpState(await again.beginSend('plugin-fetch', OP).catch((e: unknown) => e))).toBe('unknown')
    expect(knownOpState(await again.beginSend('plugin-fetch', OP2).catch((e: unknown) => e))).toBe('sent')
    // Written back as unknown, so a third start reads the same and does not tell again from a file that still says sending.
    expect(onDisk().ops.find((o) => o.id === OP)!.state).toBe('unknown')
    const third = await open()
    expect(third.sendStatus(OP)).toBe('unknown')
    expect(told).toHaveLength(1)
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
})

describe('what the permit left (the leader switch turned off again)', () => {
  const write = (rel: string[], value: unknown) => {
    fs.mkdirSync(path.join(home, ...rel.slice(0, -1)), { recursive: true })
    fs.writeFileSync(path.join(home, ...rel), JSON.stringify(value))
  }

  it('an outcome the permit kept in the data stands over the ledger, for a placed plugin\'s ids only', async () => {
    write(['cache', 'leader-op-outcomes.json'], [
      { id: OP, state: 'sent', by: 'machine-a', at: new Date().toISOString() },
      { id: 'leader-own:not-a-plugin-send', state: 'sent', by: 'machine-a', at: new Date().toISOString() },
    ])
    const l = await open()
    expect(l.sendStatus(OP)).toBe('sent')
    expect(l.sendStatus('leader-own:not-a-plugin-send')).toBe('free')
  })

  it('an op the permit registered and listed with no outcome (its unresolved list) opens as unknown: never sent again', async () => {
    write(['local', 'leader-switch', 'unresolved-ops.json'], { at: new Date().toISOString(), ops: [{ id: OP, state: 'registered', by: 'machine-a', nonce: 'n' }, { id: 'leader-own:x', state: 'registered', by: 'a', nonce: 'n' }] })
    const l = await open()
    expect(l.sendStatus(OP)).toBe('unknown')
    expect(l.sendStatus('leader-own:x')).toBe('free')
    expect(knownOpState(await l.beginSend('plugin-fetch', OP).catch((e: unknown) => e))).toBe('unknown')
    expect(onDisk().ops.map((o) => `${o.id}=${o.state}`)).toEqual([`${OP}=unknown`])
  })
})

describe('the file', () => {
  it('is written whole through a temp file and a rename: no temp file is left, mode 0600, and the last good copy is kept beside it', async () => {
    const l = await open()
    await l.beginSend('plugin-fetch', OP)
    l.reportSend(OP, 'sent')
    await l.settled()
    expect(fs.readdirSync(cache()).sort()).toEqual(['solo-send-ledger.json', 'solo-send-ledger.json.bak'])
    expect(fs.statSync(soloLedgerFile(home)).mode & 0o777).toBe(0o600)
    // The copy is the file as it was before the last write.
    expect(JSON.parse(fs.readFileSync(`${soloLedgerFile(home)}.bak`, 'utf8')).ops[0].state).toBe('sending')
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
    expect(fs.existsSync(cache())).toBe(false)
    expect(l.sendStatus(OP)).toBe('free')
  })
})

describe('a file that cannot be read never frees an op', () => {
  const seed = async (...states: Array<[string, 'sent' | 'sending']>) => {
    const l = await SoloSendLedger.open(home, { onUnknown: () => {} })
    for (const [id, s] of states) { await l.beginSend('plugin-fetch', id); if (s === 'sent') l.reportSend(id, 'sent'); await l.settled() }
    await l.settled()
  }

  it('a damaged file is moved aside and read back from the last good copy, exactly as it was', async () => {
    await seed([OP, 'sent'], [OP2, 'sending'])
    // The copy beside the file holds what it held before OP2 began: OP, sent. The file itself is garbage with no id in it.
    fs.writeFileSync(soloLedgerFile(home), 'garbage')
    const l = await open()
    expect(l.blocked()).toBeNull()
    expect(asides()).toHaveLength(1)
    expect(l.sendStatus(OP)).toBe('sent')
    expect(onDisk().ops.map((o) => `${o.id}=${o.state}`)).toEqual([`${OP}=sent`])
  })

  it('ids only the damaged text names are unknown on top of the copy', async () => {
    await seed([OP, 'sent'], [OP2, 'sending'])
    fs.writeFileSync(soloLedgerFile(home), `{"ops":[{"id":"${OP2}","state":"sen`)
    const l = await open()
    expect(ids(l)).toEqual([`${OP}=sent`, `${OP2}=unknown`].sort())
    expect(knownOpState(await l.beginSend('plugin-fetch', OP2).catch((e: unknown) => e))).toBe('unknown')
  })

  it('ids found in the text of a file torn through its middle are unknown, never free, whatever state they had', async () => {
    fs.mkdirSync(cache(), { recursive: true })
    fs.writeFileSync(soloLedgerFile(home), `{"version":1,"ops":[{"id":"${OP}","state":"sent","at":"x"},{"id":"${OP2}","state":"sendi`)
    const l = await open()
    expect(l.blocked()).toBeNull()
    expect(ids(l)).toEqual([`${OP}=unknown`, `${OP2}=unknown`].sort())
    expect(knownOpState(await l.beginSend('plugin-fetch', OP2).catch((e: unknown) => e))).toBe('unknown')
    expect(asides()).toHaveLength(1)
  })

  it('an empty file is damage too, not an empty ledger: with no copy and no id it blocks every begin until the person checks', async () => {
    fs.mkdirSync(cache(), { recursive: true })
    fs.writeFileSync(soloLedgerFile(home), '')
    const l = await open()
    expect(l.blocked()).toMatch(/no op could be read/)
    const err = await l.beginSend('plugin-fetch', OP).catch((e: unknown) => e)
    expect(isPermitRefusal(err)).toBe(true)
    expect(knownOpState(err)).toBeNull()
    expect((err as Error).message).toMatch(/Walnut Health/)
    expect(fs.existsSync(soloLedgerFile(home))).toBe(false)
    expect(asides()).toHaveLength(1)
  })

  it('bytes that name no id and have no copy block every begin; the person\'s "I checked" starts again, keeps who said so, and lifts the block', async () => {
    fs.mkdirSync(cache(), { recursive: true })
    fs.writeFileSync(soloLedgerFile(home), Buffer.from([0xff, 0xfe, 0x00, 0x13, 0x37]))
    const l = await open()
    expect(l.blocked()).not.toBeNull()
    expect(await l.beginSend('plugin-fetch', OP).catch(() => 'refused')).toBe('refused')
    await l.reset('human')
    expect(l.blocked()).toBeNull()
    await l.beginSend('plugin-fetch', OP)
    expect(onDisk().resets).toEqual([expect.objectContaining({ by: 'human' })])
  })

  it('a good ledger is never wiped by a reset', async () => {
    const l = await open()
    await expect(l.reset('human')).rejects.toThrow(/not blocked/)
  })

  it('a file that cannot be read for another reason (not damage) blocks and is not moved', async () => {
    fs.mkdirSync(soloLedgerFile(home), { recursive: true })
    const l = await open()
    expect(l.blocked()).toMatch(/cannot be read/)
    expect(asides()).toEqual([])
  })

  it('an entry whose state this version does not know is kept as unknown, never dropped', async () => {
    fs.mkdirSync(cache(), { recursive: true })
    fs.writeFileSync(soloLedgerFile(home), JSON.stringify({ version: 2, ops: [{ id: OP, state: 'held-for-review', at: new Date().toISOString() }, { id: OP2, state: 'sent', at: new Date().toISOString() }] }))
    const l = await open()
    expect(ids(l)).toEqual([`${OP}=unknown`, `${OP2}=sent`].sort())
    expect(knownOpState(await l.beginSend('plugin-fetch', OP).catch((e: unknown) => e))).toBe('unknown')
  })

  it('the ids a torn text names are found in both the ledger\'s shape and as bare tokens', () => {
    expect(scrapeOpIds(`{"ops":[{"id":"a:b\\"c"},{"id":"${OP}"}] junk plugin-backend:zed:1 and mail:d1:2,`).sort()).toEqual(['a:b"c', OP, 'plugin-backend:zed:1', 'mail:d1:2'].sort())
  })

  it('a damaged file never becomes the last good copy', async () => {
    await seed([OP, 'sent'])
    const good = fs.readFileSync(`${soloLedgerFile(home)}.bak`, 'utf8')
    fs.writeFileSync(soloLedgerFile(home), 'garbage')
    const l = await open()
    expect(l.blocked()).toBeNull()
    expect(l.sendStatus(OP)).not.toBe('free')
    expect(fs.readFileSync(`${soloLedgerFile(home)}.bak`, 'utf8')).toBe(good)
  })
})
