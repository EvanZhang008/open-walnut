/**
 * A press on the mic button, as the page's click report names it.
 *
 * Every click over its budget logs one line with what was pressed (web/src/utils/click-latency.ts
 * describeClickTarget: the control's tag and most specific class, and its parent's class, never
 * its words). The mic's lines are found by that text: "button.mic-btn < div.mic-btn-wrapper" is
 * the press that starts a take, "button.mic-recording < div.mic-btn-wrapper" the one that stops
 * it. A class renamed in MicButton.tsx would lose those lines without a sound, so the real
 * button is drawn here, idle and recording, and described.
 *
 * Real React over linkedom; the speech hook is a stand-in whose state the test sets.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const stt = vi.hoisted(() => ({
  state: {
    isSupported: true, isRecording: false, isTranscribing: false, error: null as string | null,
    toggleRecording: () => {}, retryWithModel: () => {}, retryLast: () => {}, discardRecording: () => {}, finishRecording: () => {},
    lastDebugPath: null, hasLastRecording: false, level: 0, micLive: false, micOpening: false, silenceWarning: false, draftNotice: null,
    isBusy: () => false,
  },
}))

vi.mock('@/hooks/useSpeechToText', () => ({ useSpeechToText: () => stt.state }))
vi.mock('@/hooks/useSttStatus', () => ({
  useSttStatus: () => ({ isLoading: false, isConfigured: true, isAvailable: true }),
  sttBlocksMic: () => false,
}))
vi.mock('@/hooks/useStableNavigate', () => ({ useStableNavigate: () => () => {} }))
vi.mock('@/hooks/useDraft', () => ({ useDraft: () => ({ text: '', setText: () => {}, clear: () => {} }) }))
vi.mock('@/api/stt', () => ({
  fetchSttDetection: async () => ({}), fetchVocab: async () => ({ words: [] }), addVocabWord: async () => ({}),
  fetchRecordings: async () => ({ recordings: [] }), retranscribeRecording: async () => ({}), MODEL_CATALOG: [],
}))
vi.mock('@/utils/voice-status', () => ({ registerVoiceInsertTarget: () => () => {} }))
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))
vi.mock('@/hooks/useSendAfterDictation', () => ({ notifyDictationActivity: () => {} }))
vi.mock('@/components/common/MicPopover', () => ({ MicPopover: () => null, ownsMicControl: () => false }))
vi.mock('@/components/common/SttDiffModal', () => ({ SttDiffModal: () => null }))

const { MicButton } = await import('../../web/src/components/common/MicButton')
const { describeClickTarget } = await import('../../web/src/utils/click-latency')

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
})

describe('the mic button in the click report', () => {
  let root: ReturnType<typeof createRoot> | undefined
  const draw = async (): Promise<Element> => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => { root!.render(createElement(MicButton, { onTranscribe: () => {} })) })
    return host.querySelector('.mic-btn-wrapper > button')!
  }
  afterEach(async () => {
    await act(async () => { root?.unmount() })
    root = undefined
    Object.assign(stt.state, { isRecording: false, micLive: false })
  })

  it('idle, the press that starts a take: button.mic-btn < div.mic-btn-wrapper', async () => {
    const button = await draw()
    expect(describeClickTarget(button)).toBe('button.mic-btn < div.mic-btn-wrapper')
    // A press lands on the icon inside it: the same control.
    expect(describeClickTarget(button.firstElementChild)).toBe('button.mic-btn < div.mic-btn-wrapper')
  })

  it('recording, the press that stops it: button.mic-recording < div.mic-btn-wrapper', async () => {
    Object.assign(stt.state, { isRecording: true, micLive: true })
    const button = await draw()
    expect(describeClickTarget(button)).toBe('button.mic-recording < div.mic-btn-wrapper')
  })
})
