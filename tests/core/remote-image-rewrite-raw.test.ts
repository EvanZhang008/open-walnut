/**
 * A remote-host session's rows pass through the image path rewrite on every read
 * (rewriteHistoryRemoteImages). An assistant row keeps the reply as the session wrote it as a short
 * `rawTail` (lib/raw-reply.ts); the rewrite must not turn that into the whole reply on every row
 * (review 2026-12-05: +74% on every remote session's parse), only on a row whose text it really
 * changes, where the raw view must still show the reply exactly as written, remote path included.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants())

const sendMock = vi.fn()
vi.mock('../../src/providers/daemon-connection.js', () => ({
  getDaemonConnection: async () => ({ send: sendMock }),
}))
vi.mock('../../src/core/config-manager.js', () => ({
  getConfig: async () => ({ hosts: { remotehost: { hostname: 'remote.example.com', user: 'admin' } } }),
}))

import { WALNUT_HOME, REMOTE_IMAGES_DIR, IMAGES_DIR } from '../../src/constants.js'
import { rewriteHistoryRemoteImages } from '../../src/core/session-history.js'
import { parseSessionMessages } from '../../src/core/history-parse.js'
import { _mirrorDownloadsSettledForTesting } from '../../src/core/remote-image-mirror.js'
import { _resetPlannedPicturesForTesting } from '../../src/core/planned-pictures.js'
import { withWholeAssistantRawText } from '../../src/lib/raw-reply.js'

const SID = '11111111-2222-3333-4444-555555555555'
const CWD = '/workspace/marina/docs'
const PICTURE_AT = 30
const CARD = '<walnut-card thread="th-a1b2c3d4e5f6" state="answered"/>'
const para = 'The beds along the fence are watered and the second row of seedlings is sorted by height, so the next pass only needs the path swept. '
/** The rewrite downloads in the background: wait for the downloads it started. */
const settle = _mirrorDownloadsSettledForTesting

/** A picture a person sent, as this machine's own store names it. */
const SENT = '1796951018835-993e0152bda6.jpg'
const written = (i: number, picture = `${CWD}/diagram.png`) => i === PICTURE_AT
  ? `See ${picture} for the layout.\n${CARD}`
  : `${para.repeat(4)}\n\nFOR_USER_STATE: answered\nFOR_USER_NOW: reply ${i}`

function remoteRows(picture?: string) {
  const base = { sessionId: SID, cwd: CWD, version: '2.1.0' }
  const lines: object[] = []
  for (let i = 0; i < 60; i++) {
    lines.push({ type: 'user', uuid: `u-${i}`, parentUuid: i ? `a-${i - 1}` : null, timestamp: new Date(Date.UTC(2026, 11, 5, 0, 0, i * 2)).toISOString(), ...base, message: { role: 'user', content: `ask ${i}` } })
    lines.push({ type: 'assistant', uuid: `a-${i}`, parentUuid: `u-${i}`, timestamp: new Date(Date.UTC(2026, 11, 5, 0, 0, i * 2 + 1)).toISOString(), ...base, message: { id: `msg_${i}`, role: 'assistant', content: [{ type: 'text', text: written(i, picture) }] } })
  }
  return parseSessionMessages(lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
}

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(REMOTE_IMAGES_DIR, { recursive: true })
  sendMock.mockReset()
  sendMock.mockResolvedValue({ ok: true, data: Buffer.from('png').toString('base64') })
  _resetPlannedPicturesForTesting()
})
afterEach(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe('a remote host\'s rows through the image path rewrite', () => {
  it('rows without a picture keep their tail, and the raw reply adds under 10% to the rows', async () => {
    const rows = remoteRows()
    const without = JSON.stringify(rows.map(({ rawText: _a, rawTail: _b, ...rest }) => rest)).length
    const out = await rewriteHistoryRemoteImages(rows, 'remotehost', SID, CWD)
    await settle()
    const assistant = out.filter((r) => r.role === 'assistant')
    assistant.forEach((r, i) => {
      if (i === PICTURE_AT) return
      expect(r, `row ${i}`).toHaveProperty('rawTail')
      expect(r, `row ${i}`).not.toHaveProperty('rawText')
    })
    expect((JSON.stringify(out).length - without) / without).toBeLessThan(0.1)
  })

  it('a row whose text the rewrite changes still shows exactly the reply as written in the raw view', async () => {
    // The one text the rewrite writes anew: a sent picture of this machine's own store named by
    // its file name reads as that picture (a host's picture keeps the words written).
    const own = path.join(IMAGES_DIR, SENT)
    await fsp.writeFile(own, 'jpg')
    const said = `\`${SENT}\``
    const rows = remoteRows(said)
    const out = await rewriteHistoryRemoteImages(rows, 'remotehost', SID, CWD)
    const row = out.filter((r) => r.role === 'assistant')[PICTURE_AT]!
    expect(row.text).toContain(own)
    expect(withWholeAssistantRawText([row])[0]!.rawText).toBe(written(PICTURE_AT, said))
    // The row handed in is not edited: its words and its short tail are the parse's.
    const before = rows.filter((r) => r.role === 'assistant')[PICTURE_AT]!
    expect(before).not.toBe(row)
    expect(before.text).not.toContain(own)
    expect(before).toHaveProperty('rawTail')
    // A second read answers the same copy.
    expect((await rewriteHistoryRemoteImages(rows, 'remotehost', SID, CWD)).filter((r) => r.role === 'assistant')[PICTURE_AT]).toBe(row)
    // Rows that name a host's picture by its path: every row as the parse holds it, its tail included.
    const plain = remoteRows()
    expect(await rewriteHistoryRemoteImages(plain, 'remotehost', SID, CWD)).toBe(plain)
  })
})
