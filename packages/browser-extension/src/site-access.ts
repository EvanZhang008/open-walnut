/**
 * Whether the extension may reach every web page: what a picture of a tab needs, and what the
 * `screenshot` capability says to Walnut.
 *
 * Chrome and Firefox answer for `<all_urls>`. Safari 27.3 answers false for that name while it
 * lists it in `permissions.getAll()` and has the access (2026-12-22, the user's Safari:
 * `captureVisibleTab` gave the picture, and the pattern for the same web pages, ALL_WEB below,
 * answered true), so agents there had no screenshot at all. There the pattern is asked when the
 * name says no; Chrome and Firefox are asked the name alone, as before.
 */
import type { ExtApi } from './ext'
import { ext, isSafari } from './ext'

/** Every web page, any scheme and host. */
const ALL_WEB = '*://*/*'

export async function allSites(api: { permissions: Pick<ExtApi['permissions'], 'contains'> } = ext, safari = isSafari): Promise<boolean> {
  const has = (origins: string[]) => Promise.resolve().then(() => api.permissions.contains({ origins })).then((v) => v === true, () => false)
  return await has(['<all_urls>']) || (safari && await has([ALL_WEB]))
}
