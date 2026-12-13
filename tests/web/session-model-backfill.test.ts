/**
 * A session panel that holds a model-less record takes the model from the status event, which
 * carries the record's model once it has one (web/src/components/sessions/model-backfill.ts).
 *
 * 2026-12-13 (task 9bceb9f2): the panel read its record again on status changes for the model. That
 * was a third record read of a first send under load, and the fix that skipped `running` made the
 * header wait for the turn's end and lost an idle launch's model until the first send.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { withEventModel } from '@/components/sessions/model-backfill'

type Rec = { claudeSessionId: string; model?: string }
const quickStart: Rec = { claudeSessionId: 's-1' }

/** The panel's copy after each status event, as SessionPanel applies them. */
const after = (events: unknown[]): Rec | null => events.reduce<Rec | null>((rec, e) => withEventModel(rec, e), quickStart)

describe('the model of a model-less session panel', () => {
  it('first turn: the model is shown at the `running` event that follows init, before the turn ends', () => {
    expect(after([{ process_status: 'running', model: 'claude-test' }])?.model).toBe('claude-test')
  })

  it('idle launch: idle, init, idle shows the model with no send', () => {
    expect(after([{ process_status: 'idle' }, { process_status: 'idle', model: 'claude-test' }])?.model).toBe('claude-test')
  })

  it('keeps the object for an event with no model, and never replaces a model it holds', () => {
    expect(withEventModel(quickStart, { process_status: 'idle' })).toBe(quickStart)
    const held: Rec = { claudeSessionId: 's-1', model: 'claude-held' }
    expect(withEventModel(held, { model: 'claude-other' })).toBe(held)
    expect(withEventModel(null, { model: 'claude-test' })).toBeNull()
  })

  // The wiring: the panel applies it on its status event and reads no record for the model there.
  it('SessionPanel takes the model from session:status-changed and reads nothing for it', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../web/src/components/sessions/SessionPanel.tsx'), 'utf8')
    const at = src.indexOf("useEvent('session:status-changed'")
    expect(at).toBeGreaterThan(-1)
    const handler = src.slice(at, src.indexOf('\n  });', at))
    expect(handler).toContain('withEventModel(')
    expect(handler).not.toContain('rereadRecord(')
  })
})
