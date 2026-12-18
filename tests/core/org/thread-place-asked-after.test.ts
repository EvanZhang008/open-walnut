/**
 * threads_explicit_open: his chat words join the one thread the turn's lines write even when that
 * line asked him a decision, since a question asked after his words cannot be what they answer
 * (QA 2026-12-18 baseline: 5 of 8 follow-ups the right line named were left as chat so). A decision
 * already waiting when he wrote still keeps them apart, and so does a held letter. Made-up garden data.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { placeTurn } from '../../../src/core/org/thread-chat-first.js'
import { joinRefusal, setOneMatter, waitsOnHisDecisionFor } from '../../../src/core/org/thread-one-matter.js'
import { setAgentFiles, setChatFirst, setExplicitOpen } from '../../../src/core/org/thread-agent-files-switch.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 18, 9, min)).toISOString()
const th = (id: string, more: Record<string, unknown> = {}) => ({ id, title: id, state: 'answered', messages: [], createdAt: at(0), updatedAt: at(0), ...more }) as never
const said = (min: number) => [{ id: `tm-0a1d0000000${min}`, text: 'make it Friday', via: 'chat', at: at(min) }]
const line = (thread: string, state: string) => ({ thread, state }) as never
function on(x: boolean) { setOneMatter(true); setAgentFiles(true); setChatFirst(true); setExplicitOpen(x) }
afterEach(() => { setOneMatter(false); setAgentFiles(false); setChatFirst(false); setExplicitOpen(false) })

describe('a decision asked after his words', () => {
  const held = th('th-0a1d0000000h', { chatOnly: at(5), forNow: at(5), messages: said(5) })
  it('this turn\'s own needs line: his words join it', () => {
    on(true)
    const pond = th('th-0a1d0000000p', { state: 'needs', needsAt: at(6), options: [{ id: 'o1', label: 'Friday' }] })
    expect(placeTurn([pond, held], [line('th-0a1d0000000p', 'needs')], [{ id: 'th-0a1d0000000h' }]).get('th-0a1d0000000h')).toEqual({ how: 'join', into: 'th-0a1d0000000p' })
    expect(joinRefusal(held as never, pond as never, 'task:node-1', false)).toBeNull()
  })
  it('a decision already waiting when he wrote: kept apart, as before', () => {
    on(true)
    const pond = th('th-0a1d0000000p', { state: 'needs', needsAt: at(2) })
    expect(placeTurn([pond, held], [line('th-0a1d0000000p', 'needs')], [{ id: 'th-0a1d0000000h' }]).get('th-0a1d0000000h')).toEqual({ how: 'chat' })
    expect(waitsOnHisDecisionFor(pond as never, held as never)).toBe(true)
    expect(joinRefusal(held as never, pond as never, 'task:node-1', false)).toContain('waits on his decision')
  })
  it('one of his words after the ask: kept apart (it may answer it)', () => {
    on(true)
    const two = th('th-0a1d0000000h', { chatOnly: at(5), forNow: at(5), messages: [...said(5), { id: 'tm-0a1d00000007', text: 'and the fish?', via: 'chat', at: at(7) }] })
    const pond = th('th-0a1d0000000p', { state: 'needs', needsAt: at(6) })
    expect(placeTurn([pond, two], [line('th-0a1d0000000p', 'needs')], [{ id: 'th-0a1d0000000h' }]).get('th-0a1d0000000h')).toEqual({ how: 'chat' })
  })
  it('a card of his (not chat only): the store keeps it apart whenever the decision was asked', () => {
    on(true)
    const card = th('th-0a1d0000000c', { messages: said(5) })
    const pond = th('th-0a1d0000000p', { state: 'needs', needsAt: at(6) })
    expect(joinRefusal(card as never, pond as never, 'task:node-1', false)).toContain('waits on his decision')
  })
  it('a letter still held counts whenever the needs came', () => {
    on(true)
    const pond = th('th-0a1d0000000p', { state: 'needs', needsAt: at(6), letter: { id: 'lt-0a1d', at: at(1) } })
    expect(waitsOnHisDecisionFor(pond as never, held as never)).toBe(true)
  })
  it('off: any decision keeps them apart', () => {
    on(false)
    const pond = th('th-0a1d0000000p', { state: 'needs', needsAt: at(6) })
    expect(waitsOnHisDecisionFor(pond as never, held as never)).toBe(true)
  })
})
