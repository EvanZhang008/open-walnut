import { useSyncExternalStore } from 'react';
import { mediaQuerySubscribe } from './useMediaQuery';

/**
 * The phone layout: one surface at a time. The task panel is the home screen,
 * and the chat, a session or a draft opens over it full screen; navigation is a
 * drawer behind the top bar's menu button. A phone held sideways (844 to 932 px
 * wide, under 500 px tall, touch) is still a phone. The CSS twin of this query
 * is every `@media (max-width: 768px), (pointer: coarse) and (max-height: 500px)`
 * block (globals.css "Responsive", phone-layout.css); the ratchet
 * tests/web/phone-media-query-ratchet.test.ts keeps them the same.
 */
export const PHONE_LAYOUT_QUERY = '(max-width: 768px), (pointer: coarse) and (max-height: 500px)';

/**
 * A narrow page that is no phone: the browser extension's side panel and popup frame Walnut at
 * about 400 px beside a desktop browser's page (web/src/popout/PopoutExtPanel.tsx). Its task panel
 * searches in place and opens rows in the frame, as a desktop's does, never a phone's full-screen
 * layers. Set once, for the whole document, before anything renders.
 */
let notPhone = false;
export function markNotAPhone(): void { notPhone = true; }

export function isPhoneLayout(): boolean {
  if (notPhone) return false;
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia(PHONE_LAYOUT_QUERY).matches;
}

/** The phone's top bar, when the page shows one (the placement hook's visual bounds; a layer that hangs under it). */
export function phoneTopBar(): HTMLElement | null {
  return typeof document === 'undefined' ? null : document.querySelector<HTMLElement>('.phone-topbar');
}

/** True while the window is phone width; re-renders when it crosses the line. */
export function usePhoneLayout(): boolean {
  return useSyncExternalStore(mediaQuerySubscribe(PHONE_LAYOUT_QUERY), isPhoneLayout, () => false);
}

/** The Home strip this window keeps (layout-record.ts): a phone has its own, so a phone showing one
 *  column never overwrites the Mac's strip of three. Decided by the device (a touch screen in the
 *  phone layout), not the width alone: a Mac window opened narrow is still the Mac's strip. */
export function homeColumnsField(): 'homeColumns' | 'phoneColumns' {
  return isPhoneLayout() && typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches ? 'phoneColumns' : 'homeColumns';
}
