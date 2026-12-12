import { experimentalOn } from '@/hooks/useExperimental';
import { isPageHidden, runWhenVisible } from './page-visibility';

/**
 * Whether the page rests now: hidden (the Mac app's window covered, a background tab) with the
 * experiment hidden_page_rests on. A resting page draws no chat stream and makes no read a push
 * asks for; each waits for the page to show. Off, a hidden page works as a shown one.
 */
export function pageRests(): boolean {
  return isPageHidden() && experimentalOn('hidden_page_rests');
}

/** Runs `fn` now, or once the page shows when it rests (the latest `fn` per key wins meanwhile). */
export function runNowOrWhenShown(key: string, fn: () => void): void {
  if (pageRests()) runWhenVisible(key, fn);
  else fn();
}
