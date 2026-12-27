/**
 * A Codex turn a restart cut is found and given to restart recovery (src/core/sessions/cut-acp-turns.ts;
 * 2026-12-27: a machine restarted under two working sessions, the Claude Code one went on by itself and the
 * Codex one read "running" for good, for such a row has no process id the startup reconciler could find dead).
 * Real: the session store and the journal files. The death's taker is a recorder.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/constants.js')>()
  return { ...actual, ...createMockConstants('walnut-cut-acp-turns') }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { createSessionRecord, getSessionByClaudeId, listSessions, updateSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js'
import { lookForCutAcpTurns, restartClosedLastTurn, startCutAcpTurns } from '../../../src/core/sessions/cut-acp-turns.js'
import { restartWitness } from '../../../src/core/sessions/restart-death.js'

const SID = 'eeeeeeee-1111-4222-8333-777777777777'
const meta = (event: Record<string, unknown>) => `${JSON.stringify({ kind: 'meta', ts: 1, event })}\n`
const ACCEPTED = meta({ type: 'prompt-accepted', commandId: 'c1', walnutMessageId: 'm1', text: 'go' }) + meta({ type: 'turn-started', commandId: 'c1' })
const FRAME = `${JSON.stringify({ kind: 'acp', frame: { text: 'turn-interrupted daemon-restart' } })}\n`
const cutBy = (reason: string) => meta({ type: 'turn-interrupted', reason, commandId: 'c1' })
const journal = () => path.join(WALNUT_HOME, 'acp-1.acp.jsonl')
let noted: string[] = []
const deps = () => ({
  rows: listSessions, startedAt: Date.now() + 1_000,
  noteDeath: async (row: { claudeSessionId: string; process_status?: string }) => { noted.push(`${row.claudeSessionId}:${row.process_status}`); return true },
})

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  _resetSessionTrackerForTesting()
  noted = []
  await createSessionRecord(SID, 't-cut', 'Acme', '/tmp', { initialProcessStatus: 'running' })
  await updateSessionRecord(SID, { engine: 'codex', acpRuntimeId: 'acp-1', acpJournalPath: journal(), process_status: 'running' })
})
afterEach(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe('what the journal says', () => {
  it.each([
    ['a restart closed the open turn', ACCEPTED + FRAME + cutBy('daemon-restart'), true],
    ['the turn still runs, in a worker that outlived the restart', ACCEPTED + FRAME, false],
    ['the turn ended', ACCEPTED + meta({ type: 'turn-ended', commandId: 'c1', stopReason: 'end_turn' }), false],
    ['the user cancelled it', ACCEPTED + cutBy('user-cancelled'), false],
    ['its worker crashed on its own', ACCEPTED + cutBy('worker-crash'), false],
    ['a restart cut an earlier turn and a new one runs', ACCEPTED + cutBy('daemon-restart') + ACCEPTED, false],
    ['nothing yet', '', false],
  ])('%s', async (_what, text, cut) => {
    await fsp.writeFile(journal(), text)
    expect(await restartClosedLastTurn(journal())).toBe(cut ? Buffer.byteLength(text) : null)
  })

  it('a journal that cannot be read says nothing', async () => {
    expect(await restartClosedLastTurn(path.join(WALNUT_HOME, 'none.jsonl'))).toBeNull()
  })

  it('what follows the line that closed the turn is still to be read', async () => {
    const upToCut = ACCEPTED + cutBy('daemon-restart')
    await fsp.writeFile(journal(), upToCut + meta({ type: 'background-work', running: [], finished: [] }))
    expect(await restartClosedLastTurn(journal())).toBe(Buffer.byteLength(upToCut))
  })
})

describe('the look after a start', () => {
  it('gives a cut turn to restart recovery as it still ran, then writes the row stopped', async () => {
    await fsp.writeFile(journal(), ACCEPTED + cutBy('daemon-restart'))
    expect(await lookForCutAcpTurns(deps())).toEqual([SID])
    expect(noted).toEqual([`${SID}:running`])
    expect(await getSessionByClaudeId(SID)).toMatchObject({
      process_status: 'stopped', status_reason: 'server_restart',
      // Past the line that closed the turn: a page opened before the resume does not read that end again.
      consumedOffset: Buffer.byteLength(ACCEPTED + cutBy('daemon-restart')),
    })
    expect(await lookForCutAcpTurns(deps())).toEqual([])
  })

  it('leaves a turn that runs, a turn of this life, a session at rest and a Claude Code session alone', async () => {
    await fsp.writeFile(journal(), ACCEPTED)
    expect(await lookForCutAcpTurns(deps())).toEqual([])
    await fsp.writeFile(journal(), ACCEPTED + cutBy('daemon-restart'))
    expect(await lookForCutAcpTurns({ ...deps(), startedAt: 1 })).toEqual([])
    await updateSessionRecord(SID, { engine: 'claude' })
    expect(await lookForCutAcpTurns(deps())).toEqual([])
    await updateSessionRecord(SID, { engine: 'codex', process_status: 'idle' })
    expect(await lookForCutAcpTurns(deps())).toEqual([])
    expect(noted).toEqual([])
  })

  it('a stopping service writes nothing recovery did not take: the next start finds it', async () => {
    await fsp.writeFile(journal(), ACCEPTED + cutBy('daemon-restart'))
    let stopping = false
    const found = await lookForCutAcpTurns({ ...deps(), noteDeath: async () => { stopping = true; return false }, stopped: () => stopping })
    expect(found).toEqual([])
    expect(await getSessionByClaudeId(SID)).toMatchObject({ process_status: 'running' })
  })

  it('looks again, for the journal is closed beside the start', async () => {
    await fsp.writeFile(journal(), ACCEPTED)
    let looked = 0
    const stop = startCutAcpTurns({ ...deps(), rows: async () => { looked++; return listSessions() }, looksMs: Array.from({ length: 50 }, (_, i) => i * 20) })
    try {
      await vi.waitFor(() => expect(looked).toBeGreaterThan(1))
      expect(noted).toEqual([])
      await fsp.writeFile(journal(), ACCEPTED + cutBy('daemon-restart'))
      await vi.waitFor(() => expect(noted).toEqual([`${SID}:running`]))
    } finally { stop() }
  })
})

it('a session a person stopped is no such death', async () => {
  const row = (await getSessionByClaudeId(SID))!
  expect(restartWitness(row, 'journal', null)).toBe('service_restarted')
  expect(restartWitness({ ...row, personStop: { id: 'ps', at: '2026-12-27T10:00:00Z', by: 'person', how: 'turn' } }, 'journal', null)).toBeNull()
  expect(restartWitness({ ...row, process_status: 'idle' }, 'journal', null)).toBeNull()
})
