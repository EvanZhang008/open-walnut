/**
 * The attachments of a message to a session ITS HOST runs (src/providers/outbound-attachments.ts
 * shipForHostSession). This server never writes that session's lines, it hands their words to the
 * host, so the pictures the words name are copied at the hand.
 *
 * 2026-12-11: there was no copy at all on that path. A picture pasted into a session a remote
 * host ran went there as this machine's `<images dir>/<file>`: the agent's Read answered "File
 * does not exist", and the chat drew a broken image.
 *
 * The copy itself (the picture lane, the files lane, their failure notes) is the one
 * RemoteSessionManager.prepareOutbound uses, covered in session-io-transfer.test.ts.
 *
 * Real: the copy step, the header reader, the event bus. Faked: the host's command link.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-outbound-attachments'))

type Send = (cmd: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>
function makeLink(send: Send = async () => ({ ok: true, written: true }), remoteDaemonDir = '/tmp/open-walnut') {
  return { connected: true, remoteDaemonDir, hasCapability: () => true, send: vi.fn(send) }
}
type Link = ReturnType<typeof makeLink>

/** The links that are up, by host name; `dial` answers link(host) when none is. */
const up = new Map<string, Link>()
const asked = vi.fn()
const dial = vi.fn<(host: string) => Promise<Link>>()
vi.mock('../../src/providers/daemon-connection.js', () => ({
  getConnectedDaemonConnection: (host: string) => { asked(host); return up.get(host) ?? null },
}))
vi.mock('../../src/core/hosts/link.js', () => ({ link: (host: string) => dial(host) }))

import { IMAGES_DIR, WALNUT_HOME } from '../../src/constants.js'
import { LINK_DOWN_REASON, _resetHostSessionAttachmentsForTesting, newCopyRecord, namesLocalAttachment, shipForHostSession } from '../../src/providers/outbound-attachments.js'
import { SHIP_FAILED_NOTE } from '../../src/providers/outbound-uploads.js'
import { withImagePaths } from '../../src/core/sessions/cloud-images.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { setRevokedHosts } from '../../src/core/session-channel/revoked-hosts.js'

const SID = '60000000-0000-4000-8000-0000000000f1'
const NAME = '1796951018835-993e0152bda6.jpg'
let picture: string

function fsWrites(link: Link) {
  return link.send.mock.calls.filter((c) => c[0] === 'fs.write').map((c) => c[1] as { path: string; data: string; encoding: string })
}

/** The error rows the session's chat was sent while `run` ran (waits for `atLeast` of them: the row follows two lazy imports). */
async function chatErrors(run: () => Promise<unknown>, atLeast = 1): Promise<Array<{ sessionId: string; taskId?: string; message: string }>> {
  const emit = vi.spyOn(bus, 'emit')
  const rows = () => emit.mock.calls.filter((c) => c[0] === EventNames.SESSION_SYSTEM_EVENT).map((c) => c[1] as { sessionId: string; taskId?: string; message: string })
  try {
    await run()
    await vi.waitFor(() => expect(rows().length).toBeGreaterThanOrEqual(atLeast))
    return rows()
  } finally {
    emit.mockRestore()
  }
}

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(IMAGES_DIR, { recursive: true })
  picture = path.join(IMAGES_DIR, NAME)
  fs.writeFileSync(picture, 'jpeg-bytes')
  up.clear()
  asked.mockReset()
  dial.mockReset()
  dial.mockRejectedValue(new Error('the host devbox cannot be reached'))
  _resetHostSessionAttachmentsForTesting()
})
afterEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {})
})

describe('a picture in a message to a session its host runs', () => {
  it('is written beside the host\'s server folder and the message names that copy', async () => {
    const link = makeLink()
    up.set('devbox', link)
    const out = await shipForHostSession('devbox', withImagePaths('why is this red?', [picture]), { sessionId: SID, taskId: 't-1' })
    expect(fsWrites(link)).toEqual([{ path: `/tmp/open-walnut-images/${NAME}`, data: Buffer.from('jpeg-bytes').toString('base64'), encoding: 'base64' }])
    expect(out).toBe(withImagePaths('why is this red?', [`/tmp/open-walnut-images/${NAME}`]))
    expect(out).not.toContain(IMAGES_DIR)
    expect(dial).not.toHaveBeenCalled()
  })

  it('goes where the host\'s server keeps its folder, when that is not /tmp', async () => {
    const link = makeLink(undefined, '/home/dev/.cache/open-walnut')
    up.set('devbox', link)
    const out = await shipForHostSession('devbox', withImagePaths('look', [picture]), { sessionId: SID })
    expect(out).toContain(`- /home/dev/.cache/open-walnut-images/${NAME}`)
  })

  it('uses the link under the other name the same machine goes by', async () => {
    const link = makeLink()
    up.set('devbox-alias', link)
    const out = await shipForHostSession('host-id-1', withImagePaths('look', [picture]), { sessionId: SID }, 'devbox-alias')
    expect(fsWrites(link)).toHaveLength(1)
    expect(out).toContain(`- /tmp/open-walnut-images/${NAME}`)
  })

  it('dials the host once when no link is up, and ships over the link it gets', async () => {
    const link = makeLink()
    dial.mockResolvedValue(link)
    const out = await shipForHostSession('devbox', withImagePaths('look', [picture]), { sessionId: SID })
    expect(dial.mock.calls).toEqual([['devbox']])
    expect(out).toContain(`- /tmp/open-walnut-images/${NAME}`)
  })

  it('a first name that cannot be dialled falls to the machine\'s other name', async () => {
    const link = makeLink()
    dial.mockImplementation(async (host) => { if (host === 'devbox-alias') return link; throw new Error(`Unknown host ${host}`) })
    const out = await shipForHostSession('host-id-1', withImagePaths('look', [picture]), { sessionId: SID }, 'devbox-alias')
    expect(dial.mock.calls).toEqual([['host-id-1'], ['devbox-alias']])
    expect(out).toContain(`- /tmp/open-walnut-images/${NAME}`)
  })

  it('with no link at all keeps its path WITH the reason, and the sender is told in the chat', async () => {
    let out = ''
    const errors = await chatErrors(async () => {
      out = await shipForHostSession('devbox', withImagePaths('look', [picture]), { sessionId: SID, taskId: 't-1' })
    })
    expect(out).toContain(`- ${picture}${SHIP_FAILED_NOTE}${LINK_DOWN_REASON})`)
    expect(out.endsWith('look')).toBe(true)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({ sessionId: SID, taskId: 't-1' })
    expect(errors[0].message).toContain(NAME)
  })

  it.each([
    ['an envelope', (m: string) => `<walnut-message kind="peer-note" from="Marina repairs" note="automatic">\n${m}\n</walnut-message>`],
    ['a conversation a move carried', (m: string) => `What was said before the move.\n\n${m}`],
  ])('behind %s, a picture that does not get there is named too, to the agent and in the chat', async (_name, wrap) => {
    const message = wrap(withImagePaths('Look at this.', [picture]))
    let down = ''
    const rows = await chatErrors(async () => { down = await shipForHostSession('devbox', message, { sessionId: SID }) })
    expect(down).toContain(`- ${picture}${SHIP_FAILED_NOTE}${LINK_DOWN_REASON})`)
    expect(rows[0]!.message).toContain(NAME)
    _resetHostSessionAttachmentsForTesting()
    up.set('devbox', makeLink(async () => ({ ok: false, error: 'the disk is full' })))
    expect(await shipForHostSession('devbox', message, { sessionId: SID })).toContain(`- ${picture}${SHIP_FAILED_NOTE}the disk is full)`)
  })

  it('a line that goes again with the same failure tells the sender once; the line still carries the reason', async () => {
    const message = withImagePaths('look', [picture])
    const outs: string[] = []
    const errors = await chatErrors(async () => {
      outs.push(await shipForHostSession('devbox', message, { sessionId: SID }))
      outs.push(await shipForHostSession('devbox', message, { sessionId: SID }))
    })
    expect(outs[0]).toContain(`${SHIP_FAILED_NOTE}${LINK_DOWN_REASON})`)
    expect(outs[1]).toBe(outs[0])
    expect(errors).toHaveLength(1)
  })

  it('a dial that got no link is not tried again for the next lines of the hand', async () => {
    await shipForHostSession('devbox', withImagePaths('one', [picture]), { sessionId: SID })
    await shipForHostSession('devbox', withImagePaths('two', [picture]), { sessionId: SID })
    expect(dial).toHaveBeenCalledTimes(1)
  })

  it('writes nothing to a revoked host: its session channel takes no words either', async () => {
    const link = makeLink()
    up.set('devbox', link)
    setRevokedHosts(['devbox'])
    try {
      const message = withImagePaths('look', [picture])
      expect(await shipForHostSession('devbox', message, { sessionId: SID })).toBe(message)
      expect(link.send).not.toHaveBeenCalled()
    } finally {
      setRevokedHosts([])
    }
  })

  it('one hand: a file copied for earlier words is named by its copy with no second copy; one that failed reads the same, with no second try', async () => {
    const link = makeLink()
    up.set('devbox', link)
    const record = newCopyRecord()
    const first = await shipForHostSession('devbox', withImagePaths('look', [picture]), { sessionId: SID }, null, record)
    expect([...record.copied]).toEqual([[picture, `/tmp/open-walnut-images/${NAME}`]])
    const again = await shipForHostSession('devbox', withImagePaths('look', [picture]), { sessionId: SID }, null, record)
    expect(again).toBe(first)
    expect(fsWrites(link)).toHaveLength(1)

    // A failure: the same words later in the hand carry the same reason, and the host is not asked again.
    _resetHostSessionAttachmentsForTesting()
    const refusing = makeLink(async () => ({ ok: false, error: 'fs.write failed: ENOSPC' }))
    up.set('devbox', refusing)
    const failed = newCopyRecord()
    const line = await shipForHostSession('devbox', withImagePaths('look', [picture]), { sessionId: SID }, null, failed)
    const words = await shipForHostSession('devbox', withImagePaths('look', [picture]), { sessionId: SID }, null, failed)
    expect(line).toContain(`${SHIP_FAILED_NOTE}fs.write failed: ENOSPC)`)
    expect(words).toBe(line)
    expect(fsWrites(refusing)).toHaveLength(1)
  })

  it('a line that goes again a moment later does not write the same picture twice', async () => {
    const link = makeLink()
    up.set('devbox', link)
    const message = withImagePaths('look', [picture])
    const first = await shipForHostSession('devbox', message, { sessionId: SID })
    expect(await shipForHostSession('devbox', message, { sessionId: SID })).toBe(first)
    expect(fsWrites(link)).toHaveLength(1)
    // The picture changed on disk: it is another picture, written again.
    fs.writeFileSync(picture, 'other-jpeg-bytes-of-another-size')
    await shipForHostSession('devbox', message, { sessionId: SID })
    expect(fsWrites(link)).toHaveLength(2)
  })

  it('the host refusing it keeps its path with the host\'s reason', async () => {
    up.set('devbox', makeLink(async () => ({ ok: false, error: 'fs.write failed: ENOSPC' })))
    let out = ''
    const errors = await chatErrors(async () => {
      out = await shipForHostSession('devbox', withImagePaths('look', [picture]), { sessionId: SID })
    })
    expect(out).toContain(`- ${picture}${SHIP_FAILED_NOTE}fs.write failed: ENOSPC)`)
    expect(errors).toHaveLength(1)
  })
})

describe('a message that names no file of this machine', () => {
  it('looks for the files its words name without holding the event loop', async () => {
    const calls = (['statSync', 'existsSync', 'realpathSync', 'accessSync', 'lstatSync'] as const).map((name) => vi.spyOn(fs, name))
    for (const words of ['plain words', 'see /tmp/not-there.png', withImagePaths('gone', ['/tmp/open-walnut-images/gone.png'])]) {
      await namesLocalAttachment(words)
      await shipForHostSession('devbox', words, { sessionId: SID })
    }
    const made = calls.map((c) => c.mock.calls.length)
    calls.forEach((c) => c.mockRestore())
    expect(made).toEqual([0, 0, 0, 0, 0])
  })
  it('comes back as it is and no link is asked for or dialled', async () => {
    const words = ['plain words', withImagePaths('already there', ['/tmp/open-walnut-images/on-the-host.png']), '']
    for (const message of words) {
      expect(await namesLocalAttachment(message)).toBe(false)
      expect(await shipForHostSession('devbox', message, { sessionId: SID })).toBe(message)
    }
    expect(asked).not.toHaveBeenCalled()
    expect(dial).not.toHaveBeenCalled()
  })

  it('a session on this server\'s own machine keeps its paths: they are that machine\'s', async () => {
    const message = withImagePaths('look', [picture])
    for (const host of ['', 'local', '__local__']) expect(await shipForHostSession(host, message, { sessionId: SID })).toBe(message)
    expect(asked).not.toHaveBeenCalled()
  })
})
