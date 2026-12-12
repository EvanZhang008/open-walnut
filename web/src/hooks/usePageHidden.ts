import { useSyncExternalStore } from 'react';
import { isPageHidden, subscribePageHidden } from '@/utils/page-visibility';

const never = () => () => {};
const no = () => false;

/**
 * Whether the whole page is hidden (document.visibilityState): the Mac app's window hidden or
 * covered, a background tab. Draws its caller once per flip, never more; `watch` false reads false
 * and watches nothing (no draw at a flip).
 */
export function usePageHidden(watch = true): boolean {
  return useSyncExternalStore(watch ? subscribePageHidden : never, watch ? isPageHidden : no, no);
}
