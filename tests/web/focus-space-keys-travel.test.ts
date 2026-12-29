/**
 * What an app keeps for a focus space (`spaceKey`) goes to the server, and so to the phone,
 * exactly when the same key of Main's does. Before 2026-12-29 the space came first in the key and
 * no such key travelled: a view picked in a space on the computer was not there on the phone.
 */
import { describe, expect, it } from 'vitest'
import { MACHINE_LOCAL_PREFIXES, machineLocalKey, syncableKey } from '../../src/core/ui-prefs-keys.js'
import { prefixedStorage } from '../../web/src/focus-spaces/app-space.js'
import { spaceKeyPrefix } from '../../web/src/focus-spaces/space-keys.js'
import { syncable } from '../../web/src/utils/ui-prefs-sync.js'

/** The key an app's storage writes in a space. */
function inSpace(key: string): string {
  let written = ''
  const base = { getItem: () => null, setItem: (k: string) => { written = k }, removeItem: () => undefined }
  prefixedStorage(spaceKeyPrefix('fs-0a1b2c3d'), () => base).setItem(key, 'x')
  return written
}

describe('a key kept for a focus space', () => {
  it.each([
    'open-walnut-time-app-view', 'walnut-todo-sort', 'walnut.deviceToken', 'draft:task',
    'open-walnut-diff-review:s1', ...MACHINE_LOCAL_PREFIXES.map((p) => `${p}x`),
  ])('%s is the space\'s own and travels as in Main', (key) => {
    expect(inSpace(key)).not.toBe(key)
    expect(syncable(inSpace(key))).toBe(syncable(key))
    expect(syncableKey(inSpace(key))).toBe(syncableKey(key))
    expect(machineLocalKey(inSpace(key))).toBe(machineLocalKey(key))
  })
})
