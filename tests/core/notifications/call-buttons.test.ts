/**
 * `call` buttons (src/core/notifications/call-buttons.ts): run only from a record this Walnut wrote, for a path on its own list,
 * and left out of the frozen /api/v1 feed.
 */
import { describe, expect, it } from 'vitest'
import { callButtonOf, withoutCallsOf, withoutCallButtons } from '../../../src/core/notifications/call-buttons.js'
import { NOTIFICATION_CALL_PATHS } from '../../../src/lib/notification-call-paths.js'
import type { NotificationRecord } from '../../../src/core/notifications/store.js'

const RESET = NOTIFICATION_CALL_PATHS[0]
const rec = (over: Record<string, unknown> = {}): NotificationRecord => ({
  id: 'n1', kind: 'operation-error', severity: 'error', title: 't', timestamp: 1, read: false, dedupKey: 'k',
  actions: [{ kind: 'navigate', label: 'Open', to: '/apps' }, { kind: 'call', label: 'Go', path: RESET, args: { checked: true } }], ...over,
}) as NotificationRecord

describe('callButtonOf', () => {
  it('runs the button at its index with the record\'s own arguments', () => {
    expect(callButtonOf(rec(), 1)).toEqual({ path: RESET, args: { checked: true } })
  })

  it('refuses a missing record, a missing or non-call button, a record that came from another machine, a path off the list, an expired button', () => {
    expect(callButtonOf(undefined, 1)).toEqual({ refusal: 'no_notification' })
    expect(callButtonOf(rec(), 7)).toEqual({ refusal: 'no_such_button' })
    expect(callButtonOf(rec(), -1)).toEqual({ refusal: 'no_such_button' })
    expect(callButtonOf(rec(), 1.5)).toEqual({ refusal: 'no_such_button' })
    expect(callButtonOf(rec(), 0)).toEqual({ refusal: 'not_a_call_button' })
    expect(callButtonOf(rec({ origin: 'replica' }), 1)).toEqual({ refusal: 'not_written_here' })
    expect(callButtonOf(rec({ actions: [{ kind: 'call', label: 'x', path: '/api/tasks', args: {} }] }), 0)).toEqual({ refusal: 'path_not_allowed' })
    expect(callButtonOf(rec({ actions: [{ kind: 'call', label: 'x', path: `${RESET}/../tasks` }] }), 0)).toEqual({ refusal: 'path_not_allowed' })
    expect(callButtonOf(rec({ actions: [{ kind: 'call', label: 'x', path: RESET, expiresAt: Date.now() - 1 }] }), 0)).toEqual({ refusal: 'expired' })
  })

  it('arguments that are not a plain object are none', () => {
    expect(callButtonOf(rec({ actions: [{ kind: 'call', label: 'x', path: RESET, args: [1] }] }), 0)).toEqual({ path: RESET, args: {} })
  })
})

describe('the /api/v1 feed leaves `call` buttons out', () => {
  it('a record keeps its other buttons, and loses `actions` when none is left', () => {
    expect(withoutCallsOf(rec()).actions).toEqual([{ kind: 'navigate', label: 'Open', to: '/apps' }])
    const only = withoutCallsOf(rec({ actions: [{ kind: 'call', label: 'Go', path: RESET }] }))
    expect('actions' in only).toBe(false)
    const plain = rec({ actions: undefined })
    expect(withoutCallsOf(plain)).toBe(plain)
    expect(withoutCallButtons('nope')).toBeUndefined()
  })
})
