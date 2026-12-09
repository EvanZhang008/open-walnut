/** Where the Org page was (web/src/components/org/org-place.ts), pure part. */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { orgPlaceHref, placeParams, writeOrgPlace } from '../../web/src/components/org/org-place.js'
import { syncable } from '../../web/src/utils/ui-prefs-sync.js'

describe('org place', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('a bare /org takes on the pick, its tab and the task beside it', () => {
    expect(placeParams({ node: 'project:garden', tab: 'team', open: 'task:t-1', listTop: 80 })).toEqual({ node: 'project:garden', tab: 'team', open: 'task:t-1' })
    expect(placeParams({ node: 'main' })).toEqual({ node: 'main' })
    // A tab means nothing without its node; nothing saved, nothing to restore.
    expect(placeParams({ tab: 'team' })).toBeNull()
    expect(placeParams({})).toBeNull()
  })

  it('a way in from another page goes to that place at once, so the page needs no second move of the URL', () => {
    const kept = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v) } })
    expect(orgPlaceHref()).toBe('/org')
    writeOrgPlace({ node: 'project:garden', tab: 'team', open: 'task:t-1', listTop: 80 })
    expect(orgPlaceHref()).toBe('/org?node=project%3Agarden&tab=team&open=task%3At-1')
  })

  it('stays on this device: ui-prefs never mirrors it', () => {
    expect(syncable('walnut.org.place')).toBe(false)
  })
})
