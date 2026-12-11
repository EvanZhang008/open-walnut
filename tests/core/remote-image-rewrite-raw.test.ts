/**
 * A remote-host session's rows pass through the image path rewrite on every read
 * (rewriteHistoryRemoteImages). An assistant row keeps the reply as the session wrote it as a short
 * `rawTail` (lib/raw-reply.ts); the rewrite must not turn that into the whole reply on every row
 * (review 2026-12-05: +74% on every remote session's parse), only on a row whose text it really
 * changes, where the raw view must still show the reply exactly as written, remote path included.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants())

const sendMock = vi.fn()
vi.mock('../../src/providers/daemon-connection.js', () => ({
  getDaemonConnection: async () => ({ send: sendMock }),
}))
vi.mock('../../src/core/config-manager.js', () => ({
  getConfig: async () => ({ hosts: { remotehost: { hostname: 'remote.example.com', user: 'admin' } } }),
}))

import { WALNUT_HOME, REMOTE_IMAGES_DIR } from '../../src/constants.js'
import { rewriteHistoryRemoteImages } from '../../src/core/session-history.js'
import { parseSessionMessages } from '../../src/core/history-parse.js'
import { sessionMirrorPath } from '../../src/core/remote-image-mirror.js'
import { _resetPlannedPicturesForTesting } from '../../src/core/planned-pictures.js'
import { withWholeAssistantRawText } from '../../src/lib/raw-reply.js'

const SID = '11111111-2222-3333-4444-555555555555'
const CWD = '/workspace/marina/docs'
const PICTURE_AT = 30
const CARD = '<walnut-card thread="th-a1b2c3d4e5f6" state="answered"/>'
const para = 'The beds along the fence are watered and the second row of seedlings is sorted by height, so the next pass only needs the path swept. '
const settle = () => new Promise((r) => setTimeout(r, 50))

const written = (i: number) => i === PICTURE_AT
  ? `See ${CWD}/diagram.png for the layout.\n${CARD}`
  : `${para.repeat(4)}\n\nFOR_USER_STATE: answered\nFOR_USER_NOW: reply ${i}`

function remoteRows() {
  const base = { sessionId: SID, cwd: CWD, version: '2.1.0' }
  const lines: object[] = []
  for (let i = 0; i < 60; i++) {
    lines.push({ type: 'user', uuid: `u-${i}`, parentUuid: i ? `a-${i - 1}` : null, timestamp: new Date(Date.UTC(2026, 11, 5, 0, 0, i * 2)).toISOString(), ...base, message: { role: 'user', content: `ask ${i}` } })
    lines.push({ type: 'assistant', uuid: `a-${i}`, parentUuid: `u-${i}`, timestamp: new Date(Date.UTC(2026, 11, 5, 0, 0, i * 2 + 1)).toISOString(), ...base, message: { id: `msg_${i}`, role: 'assistant', content: [{ type: 'text', text: written(i) }] } })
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

  it('a row whose picture path is rewritten still shows exactly the reply as written in the raw view', async () => {
    const rows = remoteRows()
    // Only the phone's snapshot read rewrites a path (a browser's row keeps the words written).
    const out = await rewriteHistoryRemoteImages(rows, 'remotehost', SID, CWD, { snapshotWaitMs: 15_000 })
    const row = out.filter((r) => r.role === 'assistant')[PICTURE_AT]!
    expect(row.text).toContain(sessionMirrorPath(SID, `${CWD}/diagram.png`))
    expect(withWholeAssistantRawText([row])[0]!.rawText).toBe(written(PICTURE_AT))
    // A browser's read of the same rows: every row as the parse holds it, its tail included.
    expect(await rewriteHistoryRemoteImages(rows, 'remotehost', SID, CWD)).toBe(rows)
  })
})
