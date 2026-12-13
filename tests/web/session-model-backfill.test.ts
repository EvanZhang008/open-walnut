/**
 * A session panel that holds a model-less record takes the model from the status event, which
 * carries the record's model (null: none yet); only an older host's event, which has no model field,
 * reads the record again, bounded (web/src/components/sessions/model-backfill.ts).
 *
 * 2026-12-13 (task 9bceb9f2): the panel read its record again on status changes for the model. That
 * was a third record read of a first send under load, and the fix that skipped `running` made the
 * header wait for the turn's end and lost an idle launch's model until the first send.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { modelFromStatusEvent, newModelBackfill } from '@/components/sessions/model-backfill'

type Rec = { claudeSessionId: string; model?: string }
const quickStart: Rec = { claudeSessionId: 's-1' }

/** The panel's copy and its rereads after each status event, as SessionPanel applies them. */
function apply(events: unknown[], start: Rec | null = quickStart): { record: Rec | null; rereads: number } {
  const b = newModelBackfill()
  let record = start
  let rereads = 0
  for (const e of events) {
    const next = modelFromStatusEvent(b, 's-1', record, e)
    record = next.record
    if (next.reread) rereads++
  }
  return { record, rereads }
}

describe('the model of a model-less session panel', () => {
  it('first turn: the model is shown at the `running` event that follows init, before the turn ends', () => {
    const { record, rereads } = apply([{ process_status: 'running', model: 'claude-test' }])
    expect(record?.model).toBe('claude-test')
    expect(rereads).toBe(0)
  })

  it('idle launch: idle, init, idle shows the model with no send and no read', () => {
    const { record, rereads } = apply([{ process_status: 'idle', model: null }, { process_status: 'idle', model: 'claude-test' }])
    expect(record?.model).toBe('claude-test')
    expect(rereads).toBe(0)
  })

  it('an event of this build saying "no model yet" reads nothing, a send\'s whole turn included', () => {
    expect(apply(['running', 'idle', 'stopped', 'stopped'].map((s) => ({ process_status: s, model: null }))).rereads).toBe(0)
  })

  // Product rule: older hosts keep working. Their events come as the host sent them, with no field.
  it('an older host\'s event (no model field) on a model-less idle record reads it once, bounded', () => {
    expect(apply([{ process_status: 'idle' }]).rereads).toBe(1)
    // Never inside a running turn (its result reads the record), never the same status twice.
    expect(apply(['running', 'stopped', 'stopped', 'stopped'].map((s) => ({ process_status: s }))).rereads).toBe(1)
    expect(apply([{ process_status: 'idle' }, { process_status: 'error' }, {}, {}]).rereads).toBe(4)
  })

  it('keeps the object for an event with no model, and never replaces or rereads a model it holds', () => {
    expect(modelFromStatusEvent(newModelBackfill(), 's-1', quickStart, { process_status: 'idle', model: null }).record).toBe(quickStart)
    const held: Rec = { claudeSessionId: 's-1', model: 'claude-held' }
    expect(modelFromStatusEvent(newModelBackfill(), 's-1', held, { model: 'claude-other' })).toEqual({ record: held, reread: false })
    expect(modelFromStatusEvent(newModelBackfill(), 's-1', held, { process_status: 'idle' })).toEqual({ record: held, reread: false })
    expect(modelFromStatusEvent(newModelBackfill(), 's-1', null, { model: 'claude-test' }).record).toBeNull()
  })

  it('starts over for another session the panel moved to', () => {
    const b = newModelBackfill()
    expect(modelFromStatusEvent(b, 's-1', quickStart, { process_status: 'idle' }).reread).toBe(true)
    expect(modelFromStatusEvent(b, 's-1', quickStart, { process_status: 'idle' }).reread).toBe(false)
    expect(modelFromStatusEvent(b, 's-2', quickStart, { process_status: 'idle' }).reread).toBe(true)
  })

  // The wiring: the panel's status handler hands the event to modelFromStatusEvent and acts on it.
  it('SessionPanel applies modelFromStatusEvent on session:status-changed', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../web/src/components/sessions/SessionPanel.tsx'), 'utf8')
    const at = src.indexOf("useEvent('session:status-changed'")
    expect(at).toBeGreaterThan(-1)
    const handler = src.slice(at, src.indexOf('\n  });', at))
    expect(handler).toMatch(/modelFromStatusEvent\(modelBackfill\.current \?\?= newModelBackfill\(\), sessionId, session, data\)/)
    expect(handler).toContain('if (forModel.reread && !engineUi.isAcp) rereadRecord();')
  })
})
