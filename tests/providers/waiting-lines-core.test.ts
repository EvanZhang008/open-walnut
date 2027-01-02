/**
 * Which messages wait in a session, as its machine reads them off its own files (src/providers/waiting-lines-core.ts):
 * written whole into the CLI that runs now, and not taken by it yet.
 */
import { describe, expect, it } from 'vitest'
import { newWaitingScan, scanWaiting, waitingLines } from '../../src/providers/waiting-lines-core.js'

const PID = 4100
const j = (o: unknown) => JSON.stringify(o) + '\n'
const marker = (id: string, words: string) => j({ type: 'user', subtype: 'walnut-injected', walnutMessageId: id, timestamp: `at ${id}`, message: { role: 'user', content: words } })
const frame = (uuid: string, state: string) => j({ type: 'command_lifecycle', command_uuid: uuid, state })
/** What Claude Code prints as it takes a line for a turn of its own: every turn's first word, never printed at boot. */
const init = j({ type: 'system', subtype: 'init', model: 'mock-model', tools: [] })
const result = j({ type: 'result', subtype: 'success', result: 'Six rows' })
const written = (uuid: string, ids: string[], pid = PID) => j({ uuid, ids, pid, at: 1 })
const waits = (stream: string | string[], records: string, pid = PID) => {
  const scan = newWaitingScan()
  for (const piece of [stream].flat()) scanWaiting(scan, piece)
  return waitingLines(scan, records, pid)
}

describe('the messages that wait in a session, by its machine', () => {
  it('a line written into the running turn waits, with its words, until the CLI takes it', () => {
    const stream = marker('qm-1', 'Count the beds') + marker('qm-2', 'Water them') + frame('u-1', 'queued') + frame('u-2', 'queued')
    const records = written('u-1', ['qm-1']) + written('u-2', ['qm-2'])
    expect(waits(stream, records)).toEqual([{ id: 'qm-1', text: 'Count the beds', at: 'at qm-1' }, { id: 'qm-2', text: 'Water them', at: 'at qm-2' }])
    for (const state of ['started', 'completed', 'cancelled']) expect(waits(stream + frame('u-1', state), records).map((l) => l.id)).toEqual(['qm-2'])
  })

  it('one sent to a session between turns is taken at once, with no frame for it: once its turn opens it waits no more', () => {
    const records = written('u-1', ['qm-1'])
    const taken = init + result + marker('qm-1', 'a') + init
    expect(waits(taken, records)).toEqual([])
    // All through its turn, and for what is typed while it runs: that one waits.
    const working = taken + j({ type: 'assistant', message: { content: [{ type: 'text', text: 'Looking' }] } })
    expect(waits(working, records)).toEqual([])
    expect(waits(working + marker('qm-2', 'b') + frame('u-2', 'queued'), records + written('u-2', ['qm-2'])).map((l) => l.id)).toEqual(['qm-2'])
    // Words that quote such a line are none.
    expect(waits(marker('qm-1', 'a') + j({ type: 'assistant', message: { content: init } }), records)).toHaveLength(1)
  })

  it('one the CLI said it queued waits past the turn before it, and past the opening of another; one no frame names was read by the turn after it', () => {
    const records = written('u-1', ['qm-1'])
    expect(waits(marker('qm-1', 'a') + frame('u-1', 'queued') + result, records)).toHaveLength(1)
    expect(waits(marker('qm-1', 'a') + frame('u-1', 'queued') + result + init, records)).toHaveLength(1)
    // Written, and the CLI has printed nothing since: it has not read it.
    expect(waits(result + marker('qm-1', 'a'), records)).toHaveLength(1)
    expect(waits(marker('qm-1', 'a') + result, records)).toEqual([])
  })

  it('a line of an earlier process, one never written whole, and one whose words are not in the part read: none', () => {
    const stream = marker('qm-1', 'a')
    expect(waits(stream, written('u-1', ['qm-1'], 77))).toEqual([])
    expect(waits(stream, j({ uuid: 'u-1', begin: ['qm-1'], pid: PID }))).toEqual([])
    expect(waits('', written('u-1', ['qm-1']))).toEqual([])
  })

  it('the first line of a start made on this machine has no uuid and opens the turn itself: it waits for nobody', () => {
    expect(waits(marker('qm-start-1', 'Count the beds'), j({ ids: ['qm-start-1'], pid: PID, at: 1 }))).toEqual([])
  })

  it('a message written again counts by its newest line, and is listed once', () => {
    const stream = marker('qm-1', 'a') + frame('u-1', 'cancelled') + marker('qm-1', 'a') + frame('u-2', 'queued')
    expect(waits(stream, written('u-1', ['qm-1']) + written('u-2', ['qm-1']))).toHaveLength(1)
    expect(waits(stream + frame('u-2', 'started'), written('u-1', ['qm-1']) + written('u-2', ['qm-1']))).toEqual([])
  })

  it('read in pieces, and with lines cut by the window or no JSON at all, it says the same', () => {
    const records = written('u-1', ['qm-1'])
    expect(waits(['"cut":"walnut-injected"}\n', marker('qm-1', 'a'), 'not json "command_lifecycle"\n', frame('u-1', 'queued')], 'cut "ids"}\n' + records)).toHaveLength(1)
  })
})
