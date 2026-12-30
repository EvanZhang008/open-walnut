import { isMacPlatform } from '@/hooks/usePanelKeyRouter'

/**
 * A press that opens nothing: the right button, or Ctrl with the left one on a Mac, asks for the
 * link's menu, and a mouse's Back and Forward buttons are the browser's.
 * ProseMirror runs its click handlers for every button when it comes up, so a handler that opens what
 * was pressed asks this first; else the link opens under the menu the same press brought up.
 */
export function isMenuPress(event: MouseEvent): boolean {
  return event.button >= 2 || (event.button === 0 && event.ctrlKey && isMacPlatform())
}
