/**
 * Entering or leaving a focus space while an app that starts fresh there is on screen: the page
 * goes to where that app was left in the space the person is in now (its front door the first
 * time), and the place it was at stays the other space's. Mounted once per window, and it also
 * keeps the last location of every section (utils/last-location.ts).
 */
import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { linkTargetFor, rememberLocation, sectionFor } from '@/utils/last-location'
import { appIdOfPath } from './app-space'
import { useFocusSnapshot } from './focus-store'
import { useAppKeyPrefix } from './useFocusApps'

/**
 * The history entry on screen and the space it belongs to (its key prefix, app-space.ts); `next`:
 * the page is on its way to that space's own place, so the entry after this one is that space's.
 * One per window, as there is one router per window.
 */
let place: { key: string; appId: string | null; prefix: string; next?: string } | null = null

/** The space the entry `key` belongs to; the one the person is in when nothing says otherwise. */
function spaceOfPlace(key: string, appId: string | null, prefix: string): string {
  if (!place || place.appId !== appId) return prefix
  return place.key !== key && place.next !== undefined ? place.next : place.prefix
}

/**
 * The page still shows the place it had in another space. The router draws a move in slices, so an
 * app that is active again already could be drawn at the old place first and keep it as its own in
 * the space the person is in now: the page draws no app while this is true.
 */
export function isPlaceOfAnotherSpace(locationKey: string, appId: string | null, prefix: string): boolean {
  return spaceOfPlace(locationKey, appId, prefix) !== prefix
}

export function useFocusAppPlace(remembers: (pathname: string) => boolean = () => true): void {
  const location = useLocation()
  const navigate = useNavigate()
  const { loaded } = useFocusSnapshot()
  const appId = appIdOfPath(location.pathname)
  const prefix = useAppKeyPrefix(appId)
  useEffect(() => {
    if (!loaded) return
    const own = spaceOfPlace(location.key, appId, prefix)
    const section = own === prefix ? null : sectionFor(location.pathname)
    if (!section) {
      place = { key: location.key, appId, prefix }
      if (remembers(location.pathname)) rememberLocation(location)
      return
    }
    place = { key: location.key, appId, prefix: own, next: prefix }
    navigate(linkTargetFor(section), { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location, loaded, appId, prefix])
}
