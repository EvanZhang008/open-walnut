/**
 * How a surface with a frame of its own asks for the link menu (LinkCaptureHost draws it). Apart from
 * the host so a chat reply can ask without taking the host's router hooks along
 * (tests/web/route-location-readers-ratchet.test.ts).
 */
import type { ContextMenuPoint } from '@/components/common/ContextMenu'
import { findLinkHandler, type RegisteredLinkHandler } from './link-handlers'

export interface LinkMenuState {
  point: ContextMenuPoint
  url: URL
  handler: RegisteredLinkHandler | null
  returnFocus: HTMLElement | null
}

type ShowMenu = (state: LinkMenuState) => void
let showMenuImpl: ShowMenu | null = null

/** The mounted host draws the menu from here on; the answer takes it away again, unless another host came. */
export function hostLinkMenu(show: ShowMenu): () => void {
  showMenuImpl = show
  return () => { if (showMenuImpl === show) showMenuImpl = null }
}

/**
 * Open the link menu for a link the caller found itself (a frame's link, with the
 * point already in this window's coordinates). A link no plugin takes gets the
 * browser and copy rows only. False when no host is mounted or the href is not http(s).
 */
export function showLinkMenu(href: string, point: ContextMenuPoint): boolean {
  if (!showMenuImpl) return false
  let url: URL
  try { url = new URL(href) } catch { return false }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  showMenuImpl({ point, url, handler: findLinkHandler(url.href)?.handler ?? null, returnFocus: null })
  return true
}
