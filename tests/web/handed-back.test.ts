/**
 * What a Stop hands back to the message box is what the person sent and nothing else: no notice,
 * hint, reference card or attachment header of Walnut's (sent again it would go out as his own
 * words), and nothing of his taken away, a pasted `<walnut-message>` included.
 *
 * What's real: the queue and its store, the riding notices, the hint blocks, the host's queue, and
 * the page's own reader (web/src/hooks/handed-back.ts). Mocked: constants.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'
import { callsOf } from '../helpers/source-calls.js'

vi.mock('../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/constants.js')>()
  return { ...actual, ...createMockConstants('walnut-handed-back') }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { editMessage, getQueue, resetCache, sendMessageToSession } from '../../src/core/session-message-queue.js'
import { createSessionRecord, _resetSessionTrackerForTesting } from '../../src/core/session-tracker.js'
import { clearRiding, rideLine } from '../../src/core/sessions/status-riding.js'
import { ANSWERED_KEY } from '../../src/core/org/thread-answered-notes.js'
import { PERSON_ONLY_SOURCES, PERSON_SEND_SOURCES } from '../../src/core/sessions/send-sent-by.js'
import { composeHinted, renderHintBlock, splitHinted } from '../../src/core/hints/hint-format.js'
import { appendReferenceCards, REFERENCE_CARDS_CLOSE, REFERENCE_CARDS_OPEN } from '../../src/core/sessions/reference-cards.js'
import { removeTaken } from '../../src/core/session-queue-lines.js'
import { applyVoiceReply } from '../../src/core/sessions/voice-reply.js'
import { upstreamPersonBlocks } from '../../src/core/sessions/upstream-blocks.js'
import { queueRowView, NO_LINE_WORDS } from '../../src/core/sessions/queue-row-view.js'
import { queueLinesOnHost } from '../../src/core/sessions/handed-holds.js'
import { linesForHost } from '../../src/providers/host-lines.js'
import { buildWalnutMessage } from '../../src/core/peers/walnut-message-tag.js'
import { attachmentHeaderBlock, videoClipBlocks } from '../../src/lib/attachment-headers.js'
import { RIDER_NOTICE_OUTCOMES } from '../../src/lib/history-walnut-riders.js'
import type { QueuedMessage } from '../../src/core/session-queue-store.js'
import { handedBackOf } from '@/hooks/handed-back'
import { queueRowBubble } from '@/hooks/useSessionSend'
import { placePrefill } from '@/components/chat/prefill-place'
import { withAttachmentText } from '@/components/common/composer-clip'

const SID = 'dddddddd-1111-4222-8333-444444444444'
const NOTICE = buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', outcome: 'status', note: 'status changes of tasks you follow, not a work request' }, body: 'The seed list is ready.' })
/** Words of his that read exactly like what Walnut adds, blank lines and spaces at their ends included. */
const PASTED = [
  `Why does this render twice?\n\n${NOTICE}`,
  `${NOTICE}\n\nWhy does this render twice?`,
  'What is this?\n\n<system-reminder>\nWalnut (rich-output): rich output mode is on.\n</system-reminder>',
  `Explain:\n\n${REFERENCE_CARDS_OPEN}\n- a card\n${REFERENCE_CARDS_CLOSE}`,
  '  two spaces first\n\n\nand a gap, then a line end\n',
]

const row = async (id: string): Promise<QueuedMessage> => (await getQueue(SID)).find((m) => m.id === id)!
/** The box after a Stop took `rows` back, as the event tells the page. */
const back = (rows: Array<Pick<QueuedMessage, 'id' | 'message' | 'asSent'>>) => handedBackOf({
  sessionId: SID, messageIds: rows.map((r) => r.id), messages: rows.map((r) => r.message), asSent: rows.map((r) => r.asSent ?? null),
}, () => undefined)
/** The same rows from a Walnut that kept no `asSent`. */
const backOld = (...messages: string[]) => handedBackOf({ sessionId: SID, messageIds: messages.map((_, i) => `qm-${i}`), messages }, () => undefined)

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  _resetSessionTrackerForTesting()
  clearRiding()
  await createSessionRecord(SID, 't-garden', 'Garden', '/tmp')
})
afterEach(async () => {
  clearRiding()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a message a Stop hands back', () => {
  it.each([...PERSON_SEND_SOURCES, ...PERSON_ONLY_SOURCES])('sent as %s with a notice riding it: his words, to the letter', async (source) => {
    for (const [i, words] of PASTED.entries()) {
      rideLine(SID, `${ANSWERED_KEY}-${i}`, '- He answered a thread of a task below you.')
      const { id } = await sendMessageToSession(SID, words, { source, messageId: `qm-${source}-${i}aaaaaaaaaa` })
      const stored = await row(id)
      expect(stored.message).toContain('He answered a thread')
      expect(back([stored]).text).toBe(words)
    }
  })

  it('every notice Walnut adds, on a row an older version queued: only his words', () => {
    for (const outcome of RIDER_NOTICE_OUTCOMES) {
      const note = buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', outcome }, body: 'The seed list is ready.' })
      expect(backOld(`Water the beds first\n\n${note}`).text, outcome).toBe('Water the beds first')
      expect(backOld(`${note}\n\nWater the beds first`).text, outcome).toBe('Water the beds first')
    }
  })

  it('hints, reference cards and headers stay out; his picture and file come back as attachments', async () => {
    const words = 'Compare these two'
    // As the page and the server compose a send: the file named by the page, the picture by the server.
    const message = withAttachmentText(words, [{ kind: 'file', name: 'beds.csv', path: '/up/beds.csv' }])
    const composed = composeHinted(appendReferenceCards(`${attachmentHeaderBlock('images', ['/home/x/images/a1.jpg'])}${message}`, `${REFERENCE_CARDS_OPEN}\n- a card\n${REFERENCE_CARDS_CLOSE}`), { before: [renderHintBlock('reply-language', 'Answer in English.')], after: [renderHintBlock('rich-output', 'Rich output mode is on.')] })
    const { id } = await sendMessageToSession(SID, message, { source: 'ui', enqueueMessage: composed, hinted: true })
    const stored = await row(id)
    for (const got of [back([stored]), backOld(stored.message)]) {
      expect(got.text).toBe(words)
      expect(got.attachments.map((a) => [a.kind, a.status, a.image?.url ?? a.path])).toEqual([['image', 'done', '/api/images/a1.jpg'], ['file', 'done', '/up/beds.csv']])
      // Sent again, it is the message he sent.
      expect(withAttachmentText(got.text, got.attachments)).toBe(message)
    }
  })

  it('a picture alone comes back with its bytes from the bubble, and no words', async () => {
    const { id } = await sendMessageToSession(SID, '', { source: 'ui', enqueueMessage: attachmentHeaderBlock('images', ['/home/x/images/b2.png']), hinted: true })
    const stored = await row(id)
    const got = handedBackOf({ messageIds: [id], messages: [stored.message], asSent: [stored.asSent ?? null] }, () => ({ text: '', images: [{ data: 'AAAA', mediaType: 'image/png', name: 'seedlings.png' }] }))
    expect(got.text).toBe('')
    expect(got.attachments).toMatchObject([{ kind: 'image', name: 'seedlings.png', image: { data: 'AAAA', url: '/api/images/b2.png' } }])
  })

  it('a recorded video comes back whole: sent again it says the same', () => {
    const message = `${attachmentHeaderBlock('files', ['/up/sample-clip.webm'])}${videoClipBlocks({ name: 'sample-clip.webm', durationMs: 65_000, stills: ['/up/sample-clip-still-0m06s.jpg'], narration: 'the bed by the wall' })}what is wrong here?`
    const got = back([{ id: 'qm-1', message, asSent: message }])
    expect(withAttachmentText(got.text, got.attachments)).toBe(message)
  })

  it('voice mode\'s hint, composed into a phone send the companion relays, is not his words', async () => {
    const words = 'Water the tomatoes first'
    const relayed = applyVoiceReply(words)
    expect(relayed).not.toBe(words)
    const own = splitHinted(relayed, upstreamPersonBlocks())!.text
    const { id } = await sendMessageToSession(SID, relayed, { source: 'mobile', messageId: 'qm-mobile-voiceaaaaaa', hinted: true, words: own })
    const stored = await row(id)
    expect(stored.message).toContain('voice-reply')
    expect(queueRowView(stored, SID, NO_LINE_WORDS).words).toBe(words)
    expect(queueRowBubble({ ...stored })?.text).toBe(words)
    // The relay is the one sender whose message holds such a block: it names the words apart.
    const relays = callsOf(readFileSync('src/providers/daemon-connection.ts', 'utf8'), 'sendMessageToSession').filter((c) => /\bsource: relayedSourceOf\('mobile'/.test(c))
    expect(relays).toEqual([expect.stringMatching(/\{ words \}/)])
  })

  it('the conversation an engine switch carried on it goes with the next message instead', async () => {
    const carried = renderHintBlock('engine-switch', 'Earlier messages: the library shelf labels are blue.')
    const { updateSessionRecord, getSessionByClaudeId } = await import('../../src/core/session-tracker.js')
    await updateSessionRecord(SID, { switchContext: { text: carried, switchId: 'es-1', at: new Date().toISOString() } })
    const { id } = await sendMessageToSession(SID, 'first ask', { source: 'ui' })
    const stored = await row(id)
    expect(stored.message).toContain('the library shelf labels are blue')
    expect((await getSessionByClaudeId(SID))?.switchContext).toBeUndefined()
    await removeTaken(SID, [id], { ran: false, rows: [stored] })
    expect(back([stored]).text).toBe('first ask')
    const again = await sendMessageToSession(SID, 'first ask', { source: 'ui' })
    expect((await row(again.id)).message).toContain('the library shelf labels are blue')
  })

  it('goes in front of what he typed since, as its own paragraph, once', () => {
    expect(placePrefill('handed-back', 'and one more', 'first ask')).toEqual({ text: 'first ask\n\nand one more', caret: 'end' })
    expect(placePrefill('handed-back', '', 'first ask').text).toBe('first ask')
    expect(placePrefill('handed-back', 'first ask', 'first ask').text).toBe('first ask')
  })
})

describe('the same words everywhere his queued message is shown', () => {
  it('the waiting bubble and the phone\'s row show what he typed, and the record itself is not sent to the phone', async () => {
    for (const [i, words] of PASTED.entries()) {
      const { id } = await sendMessageToSession(SID, words, { source: 'ui', messageId: `qm-shown-${i}aaaaaaaaaa` })
      const stored = await row(id)
      expect(queueRowBubble({ ...stored })?.text).toBe(words)
      const view = queueRowView(stored, SID, NO_LINE_WORDS)
      expect(view.words).toBe(words)
      expect(view).not.toHaveProperty('asSent')
    }
  })

  it('an edit is what comes back, with what he attached', async () => {
    const { id } = await sendMessageToSession(SID, 'draft words', { source: 'ui', enqueueMessage: `${attachmentHeaderBlock('images', ['/home/x/images/a1.png'])}draft words`, hinted: true })
    expect(await editMessage(SID, id, PASTED[0])).toBe(true)
    const got = back([await row(id)])
    expect(got.text).toBe(PASTED[0])
    expect(got.attachments).toHaveLength(1)
  })

  it('a row handed to the host that runs the session keeps them there', async () => {
    const { id } = await sendMessageToSession(SID, PASTED[0], { source: 'ui' })
    const { queued } = await linesForHost(SID, 'garden-host', [await row(id)])
    expect(queued[0]!.asSent).toBe(PASTED[0])
    const HOST_SID = 'eeeeeeee-1111-4222-8333-444444444444'
    await queueLinesOnHost(HOST_SID, queued, 'ui')
    expect((await getQueue(HOST_SID))[0]!.asSent).toBe(PASTED[0])
  })

  it('a message no person sent keeps no such record', async () => {
    const { id } = await sendMessageToSession(SID, 'A reminder from the seed task.', { source: 'agent' })
    expect(await row(id)).not.toHaveProperty('asSent')
  })
})
