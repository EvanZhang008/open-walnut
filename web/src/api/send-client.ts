/**
 * Which app this page is, said on every same-origin `/api/` call (`x-walnut-client`, ./auth-fetch.ts)
 * and on the socket (`?client=`, ./ws.ts): `mac` inside the Mac app's web view, else `web`. The server
 * names it on every message a person sends (src/core/sessions/sent-from.ts), so the session knows
 * which app the words came from.
 */
import { inMacApp } from '@/utils/mac-app';

export const SEND_CLIENT_HEADER = 'x-walnut-client';
export const SEND_CLIENT_PARAM = 'client';

export function sendClientName(w: Window = window): 'mac' | 'web' {
  return inMacApp(w) ? 'mac' : 'web';
}
