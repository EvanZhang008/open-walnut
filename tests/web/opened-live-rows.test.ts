/**
 * The fold a turn's end draws opens with the live row he had opened (web/src/components/sessions/opened-live-rows.ts).
 * The walk on a page is codex-order-parity.spec.ts, with the saved rows held back until he opened the row.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { noteLiveRow, takesOpenedRow, type LiveRows } from '../../web/src/components/sessions/opened-live-rows'
import { _clearTurnFolds, foldIsOpen, openTurnFoldAsDrawn } from '../../web/src/components/sessions/TurnFolds'
import type { SessionHistoryMessage } from '../../web/src/types/session'

type Members = Parameters<typeof noteLiveRow>[1]
const call = (toolUseId: string) => ({ type: 'tool_call', toolUseId, name: 'Bash', status: 'done' }) as unknown as Members[number]
const thought = (msgId: string) => ({ type: 'thinking', msgId, content: 'Look at the bed.' }) as unknown as Members[number]
const saved = (more: Partial<SessionHistoryMessage>) => ({ role: 'assistant', text: '', timestamp: '2026-12-06T09:00:00.000Z', ...more }) as SessionHistoryMessage
const tool = (toolUseId: string) => ({ name: 'Bash', toolUseId, result: 'ok' }) as NonNullable<SessionHistoryMessage['tools']>[number]

describe('a live row he opened, taken into a fold', () => {
  it('is known by any call or reasoning of it, however the saved rows are split', () => {
    const live: LiveRows = new Map()
    noteLiveRow(live, [thought('m-1'), call('t-1'), call('t-2')], () => true)
    noteLiveRow(live, [call('t-3')], () => false)
    expect(takesOpenedRow([saved({ msgId: 'm-0', text: 'before' }), saved({ msgId: 'm-9', tools: [tool('t-2')] })], live)).toBe(true)
    expect(takesOpenedRow([saved({ msgId: 'm-1', thinking: 'Look at the bed.' })], live)).toBe(true)
    // A row he left shut, words of the same message, and rows the page did not draw live.
    expect(takesOpenedRow([saved({ msgId: 'm-3', tools: [tool('t-3')] })], live)).toBe(false)
    expect(takesOpenedRow([saved({ msgId: 'm-1', text: 'words' })], live)).toBe(false)
    expect(takesOpenedRow([saved({ tools: [tool('t-2')] })], new Map())).toBe(false)
  })

  it('is asked at the moment the fold takes it: a row he shut again opens nothing', () => {
    let open = true
    const live: LiveRows = new Map()
    noteLiveRow(live, [call('t-1')], () => open)
    open = false
    expect(takesOpenedRow([saved({ tools: [tool('t-1')] })], live)).toBe(false)
  })

  it('opens the fold as it is drawn', () => {
    _clearTurnFolds()
    openTurnFoldAsDrawn('turn:m-1')
    expect(foldIsOpen('turn:m-1', null)).toBe(true)
  })

  it('every live row of steps drawn outside a fold is written down: a run, a stretch of reasoning, a mixed group', () => {
    const src = fs.readFileSync('web/src/components/sessions/SessionChatHistory.tsx', 'utf8')
    expect(src.match(/noteLiveRow\(liveRowsNow, /g)).toHaveLength(3)
    expect(src).toMatch(/if \(takesOpenedRow\(rows, committedLiveRows\.current\)\) openTurnFoldAsDrawn\(key\)/)
    // Each fold that takes them asks: the turn's steps, an answer's reasoning beside them, that reasoning alone, and it under his message's notes.
    expect(src.match(/\bkeepsOpened\((?!key: )/g)).toHaveLength(4)
    expect(src.match(/<SessionThinking key=\{`fold-thinking-[^\n]*disclosureId=\{disclosureIds\.thinkingText\(/g)).toHaveLength(3)
    expect(src).toMatch(/if \(answerThinking\) keepsOpened\(turnFoldKey\(id\), thoughtOf\(next\)\)/)
  })
})
