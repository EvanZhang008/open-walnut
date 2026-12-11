/**
 * Words with a picture, handed to a session its host runs: a send's lines (src/providers/
 * host-lines.ts linesForHost), a start's first message (host-judged-runner.ts), an answer to a
 * prompt (remote-judged-session.ts transport.prepareOutbound). The picture is this machine's, so
 * it is copied to the host before the words are handed over, and they name the host's copy.
 * (A resume's lines: tests/providers/host-resume.test.ts.)
 *
 * 2026-12-11: the words went as they were. A picture pasted into a session a remote host ran
 * reached the agent as `<this machine's images dir>/<file>`, which its Read could not open.
 *
 * Real: SessionRunner and its bus subscription, both queues' store, judge-of, the copy step.
 * Faked: the leader side's requests to the host, and the host's command link (a recorder).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-host-judged-send-attachments'))

type Send = (cmd: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>
/** What happened, in order: a picture written to the host, a hand of words to it. */
const order: string[] = []
const link = {
  connected: true, remoteDaemonDir: '/tmp/open-walnut', hasCapability: () => true,
  send: vi.fn<Send>(async (cmd) => { order.push(cmd); return { ok: true, written: true } }),
}
/** Is the host's command link up? `dial` answers a fresh dial of it. */
const net = { up: true }
const dial = vi.fn(async (): Promise<typeof link> => { throw new Error('the host devbox cannot be reached') })
vi.mock('../../src/providers/daemon-connection.js', () => ({
  disconnectAllDaemons: vi.fn(),
  probeDaemonSession: vi.fn(async () => ({ alive: false })),
  getConnectedDaemonConnection: (host: string) => (net.up && host === 'devbox' ? link : null),
}))
vi.mock('../../src/core/hosts/link.js', () => ({ link: () => dial() }))
vi.mock('../../src/providers/cloud-session-link.js', () => ({ CloudSessionLink: vi.fn() }))

import { harness, probeSetup, probeTeardown, settle } from '../helpers/runner-probe-harness.js'
import { _resetHostJudgedRunnerForTesting } from '../../src/providers/host-judged-runner.js'
import { linesForHost } from '../../src/providers/host-lines.js'
import { _resetHostSessionAttachmentsForTesting, LINK_DOWN_REASON } from '../../src/providers/outbound-attachments.js'
import { SHIP_FAILED_NOTE } from '../../src/providers/outbound-uploads.js'
import { _resetJudgeOfForTesting, noteHostJudged, setHostJudgeProbe } from '../../src/core/sessions/judge-of.js'
import { _setActiveLeaderSideForTesting } from '../../src/core/session-channel/leader-boot.js'
import { _resetHostSessionTasksForTesting } from '../../src/core/session-channel/leader-tasks.js'
import { _resetRemoteJudgedSessionsForTesting, remoteJudgedSession } from '../../src/providers/remote-judged-session.js'
import type { LeaderSide } from '../../src/core/session-channel/leader-side.js'
import { applyHanded } from '../helpers/handed-rows.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { withImagePaths } from '../../src/core/sessions/cloud-images.js'
import { IMAGES_DIR } from '../../src/constants.js'

const HOST_SID = '50000000-0000-4000-8000-0000000000f7'
const NAME = '1796951018835-993e0152bda6.jpg'
const ON_HOST = `/tmp/open-walnut-images/${NAME}`
let picture: string

function fakeSide() {
  const sent: Array<{ op: string; host: string; body: Record<string, unknown> }> = []
  const side = {
    resyncNow: () => {},
    sendToHost: async (host: string, body: Record<string, unknown>) => {
      order.push('send')
      sent.push({ op: 'send', host, body })
      return { ok: true }
    },
    startOnHost: async (host: string, body: Record<string, unknown>) => {
      order.push('start')
      sent.push({ op: 'start', host, body })
      return { ok: true, sessionId: body.preassignedSessionId as string, title: 'Host title' }
    },
  }
  _setActiveLeaderSideForTesting(side as unknown as LeaderSide)
  return { sent }
}

async function hostRow(sid = HOST_SID) {
  await applyHanded({
    hostId: 'devbox', renames: [], cursor: { logId: 'L', seq: 1 },
    rows: [{ sid, born: true, patch: { claudeSessionId: sid, taskId: '', project: 'p', host: 'devbox', judge: 'host', process_status: 'idle', startedAt: 'x', lastActiveAt: 'x', messageCount: 0 } }],
  })
  noteHostJudged(sid, 'devbox')
}

async function queuePictureLine(id: string, words = 'why is this red?') {
  const { enqueueMessage } = await import('../../src/core/session-message-queue.js')
  const message = withImagePaths(words, [picture])
  await enqueueMessage(HOST_SID, message, { id, sentBy: 'person' })
  return message
}

beforeEach(async () => {
  await probeSetup()
  _resetJudgeOfForTesting()
  _resetRemoteJudgedSessionsForTesting()
  _resetHostJudgedRunnerForTesting()
  _resetHostSessionTasksForTesting()
  _resetHostSessionAttachmentsForTesting()
  fs.mkdirSync(IMAGES_DIR, { recursive: true })
  picture = path.join(IMAGES_DIR, NAME)
  fs.writeFileSync(picture, 'jpeg-bytes')
  order.length = 0
  link.send.mockClear()
  dial.mockClear()
  net.up = true
})
afterEach(async () => {
  vi.useRealTimers()
  _setActiveLeaderSideForTesting(null)
  _resetHostJudgedRunnerForTesting()
  _resetJudgeOfForTesting()
  _resetRemoteJudgedSessionsForTesting()
  await probeTeardown()
})

describe('a line with a picture, to a session its host runs', () => {
  it('copies the picture to the host first, then hands the line naming the host\'s copy', async () => {
    const h = harness()
    h.runner.init()
    await settle(100)
    await hostRow()
    const queued = await queuePictureLine('qm-pic-1')
    const side = fakeSide()
    bus.emit(EventNames.SESSION_SEND, { sessionId: HOST_SID, message: queued }, ['*'], { source: 'web' })
    await vi.waitFor(() => expect(side.sent).toHaveLength(1))
    expect(order).toEqual(['fs.write', 'send'])
    expect(link.send.mock.calls[0][1]).toMatchObject({ path: ON_HOST, encoding: 'base64', data: Buffer.from('jpeg-bytes').toString('base64') })
    const lines = side.sent[0].body.queued as Array<{ id: string; message: string; sentBy: string }>
    expect(lines).toEqual([{ id: 'qm-pic-1', message: withImagePaths('why is this red?', [ON_HOST]), sentBy: 'person' }])
    // Nothing handed to the host names this machine's folder: the send's own copy of the words
    // names the host's copy too, and the picture crossed once.
    expect(side.sent[0].body.message).toBe(withImagePaths('why is this red?', [ON_HOST]))
    expect(JSON.stringify(side.sent[0].body)).not.toContain(IMAGES_DIR)
    expect(link.send).toHaveBeenCalledTimes(1)
  })

  it('a line with no picture goes as it is and no link is touched', async () => {
    const h = harness()
    h.runner.init()
    await settle(100)
    await hostRow()
    const { enqueueMessage } = await import('../../src/core/session-message-queue.js')
    await enqueueMessage(HOST_SID, 'hello', { id: 'qm-plain-1', sentBy: 'person' })
    const side = fakeSide()
    bus.emit(EventNames.SESSION_SEND, { sessionId: HOST_SID, message: 'hello' }, ['*'], { source: 'web' })
    await vi.waitFor(() => expect(side.sent).toHaveLength(1))
    expect(side.sent[0].body).toMatchObject({ message: 'hello', queued: [{ id: 'qm-plain-1', message: 'hello', sentBy: 'person' }] })
    expect(link.send).not.toHaveBeenCalled()
    expect(dial).not.toHaveBeenCalled()
  })

  it('with no command link the line still goes, carrying the reason after the path, never the bare path', async () => {
    const h = harness()
    h.runner.init()
    await settle(100)
    await hostRow()
    const queued = await queuePictureLine('qm-pic-2')
    const side = fakeSide()
    net.up = false
    bus.emit(EventNames.SESSION_SEND, { sessionId: HOST_SID, message: queued }, ['*'], { source: 'web' })
    await vi.waitFor(() => expect(side.sent).toHaveLength(1))
    const [line] = side.sent[0].body.queued as Array<{ message: string }>
    expect(line.message).toContain(`- ${picture}${SHIP_FAILED_NOTE}${LINK_DOWN_REASON})`)
    expect(line.message.endsWith('why is this red?')).toBe(true)
    expect(dial).toHaveBeenCalledTimes(1)
  })

  it('linesForHost: words no line carried are copied on their own', async () => {
    await hostRow()
    const hand = await linesForHost(HOST_SID, 'devbox', [], withImagePaths('look', [picture]))
    expect(hand).toEqual({ queued: [], words: withImagePaths('look', [ON_HOST]) })
    expect(link.send).toHaveBeenCalledTimes(1)
  })
})

describe('the other words handed to a session its host runs', () => {
  it('a start\'s first message: its picture is copied before the start goes', async () => {
    const h = harness()
    setHostJudgeProbe((host) => host === 'devbox')
    const { createSessionRecord } = await import('../../src/core/session-tracker.js')
    const { updateTask } = await import('../../src/core/task-manager.js')
    await updateTask('gate-task-b', { phase: 'TODO' })
    const seeded = '50000000-0000-4000-8000-0000000000d7'
    await createSessionRecord(seeded, 'gate-task-b', 'p', '/w', { host: 'devbox', title: 'Seeded', initialProcessStatus: 'idle', initialStatusReason: 'awaiting_spawn' })
    const side = fakeSide()
    await h.runner.startSession({ taskId: 'gate-task-b', message: withImagePaths('start on this', [picture]), host: 'devbox', preassignedSessionId: seeded } as never, 'test')
    const start = side.sent.find((s) => s.op === 'start')!
    // The start's words come framed (who sent them, its hints): the picture's line is what counts.
    expect(start.body.message).toContain(withImagePaths('start on this', [ON_HOST]))
    expect(start.body.message).not.toContain(IMAGES_DIR)
    expect(order.slice(0, 2)).toEqual(['fs.write', 'start'])
  })

  it('an answer to a prompt (the proxy\'s prepareOutbound): copied from here, not asked of the host', async () => {
    const calls = vi.fn()
    const { setRemoteJudgedCaller } = await import('../../src/providers/remote-judged-session.js')
    setRemoteJudgedCaller(async (host, body) => { calls(host, body.member); return null })
    const proxy = remoteJudgedSession(HOST_SID, 'devbox', 'native')
    const out = await proxy.transport.prepareOutbound(withImagePaths('this one', [picture]))
    expect(out).toBe(withImagePaths('this one', [ON_HOST]))
    expect(link.send.mock.calls.map((c) => c[0])).toEqual(['fs.write'])
    // The host's own transport is a local one: asked, it answered the words unchanged.
    expect(calls).not.toHaveBeenCalled()
  })
})
