/**
 * Entering or leaving a focus space while an app that starts fresh there is on screen: the page
 * goes to where that app was left in the space the person is in now (its front door the first
 * time), and the place it was at stays the other space's. Mounted once under the router the apps
 * are drawn in (App.tsx; an app's own window, popout/PopoutAppView.tsx), and it also keeps where
 * the person was, in the store that router's `memory` names.
 */
import { useEffect } from 'react'
import { useLocation, useNavigate, type Location } from 'react-router-dom'
import { AppPlaces } from './app-places'
import { appIdOfPath } from './app-space'
import { useFocusSnapshot } from './focus-store'
import { useAppKeyPrefix } from './useFocusApps'

/**
 * Where this router's places are kept. `prefix`: the space, as the page was drawn for it; the one
 * the person is in at that moment can already be the next.
 */
export interface PlaceMemory {
  remember(location: Location, prefix: string): void
  /** Where the page at `pathname` was left in that space. */
  placeOf(pathname: string, prefix: string): string
}

/** The move between spaces names, in the entry it opens, the space that entry is for. */
const openedFor = (location: Location): string | undefined => {
  const space = (location.state as { walnutFocusSpace?: unknown } | null)?.walnutFocusSpace
  return typeof space === 'string' ? space : undefined
}

/** The page was opened by a move between spaces: the app is back at a place, not sent to one. */
export function openedByMove(location: Location): boolean {
  return openedFor(location) !== undefined
}

const places = new AppPlaces()

/**
 * The page still shows the place it had in another space. The router draws a move in slices, so an
 * app that is active again already could be drawn at the old place first and keep it as its own in
 * the space the person is in now: the page draws no app while this is true.
 */
export function isPlaceOfAnotherSpace(location: Location, appId: string | null, prefix: string): boolean {
  return places.spaceOf(location.key, appId, prefix, openedFor(location)) !== prefix
}

export function useFocusAppPlace(memory: PlaceMemory): void {
  const location = useLocation()
  const navigate = useNavigate()
  const { loaded } = useFocusSnapshot()
  const appId = appIdOfPath(location.pathname)
  const prefix = useAppKeyPrefix(appId)
  useEffect(() => {
    if (!loaded) return
    if (places.arrive(location.key, appId, prefix, openedFor(location))) {
      navigate(memory.placeOf(location.pathname, prefix), { replace: true, state: { walnutFocusSpace: prefix } })
    } else memory.remember(location, prefix)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location, loaded, appId, prefix])
}
