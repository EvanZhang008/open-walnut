/**
 * The change between a release's two Mac apps, end to end, for scripts/desktop-update-e2e.mjs --chromium:
 * the Swift app's own page presses Download and Restart to Switch in Settings, the app on Electron comes up
 * and serves the console, and the way back is pressed there: by its page (a test copy, whose page can be
 * asked), or by the item in its app menu, with a page that never answers again when that can be arranged.
 */
import fs from 'node:fs'

export const FLAG = 'e2e-edition-changed'

/** In the page: opens Settings and presses the row's button once for each word it has. `once`: not again after a change. */
export const presser = (once) => `(() => {
  if (window.__walnutPresses) return true; window.__walnutPresses = true;
  let last = '';
  setInterval(async () => {
    if (${once} && localStorage.getItem('${FLAG}')) return;
    const answer = await window.webkit.messageHandlers.walnutUpdate.postMessage({ op: 'getState' }).catch(() => null);
    const s = answer && answer.state;
    if (!s || !s.otherEdition || !s.otherEdition.available || !['up-to-date', 'idle'].includes(s.status)) return;
    const b = document.querySelector('[data-testid="settings-mac-edition-btn"]');
    if (!b) { const go = document.querySelector('[data-testid="sidebar-core-app-settings"]'); if (go) go.click(); return; }
    const says = b.textContent.trim();
    if (b.disabled || says === last || !['Download', 'Restart to Switch'].includes(says)) return;
    last = says;
    if (says !== 'Download') localStorage.setItem('${FLAG}', '1');
    console.log('[app-update-e2e] pressing ' + says);
    b.click();
  }, 1000);
  return true;
})()`

/** Typed in the app on Chromium only. Over 64 KB, so the server never gets it: only the way back carries it. */
const BACK_KEY = 'draft:session:made-up-back'
const BACK_WORDS = 'typed there \u4f60\u597d \ud83c\udf30 "and back"\n'.repeat(12_000)
const digest = (text) => { let h = 5381; for (let i = 0; i < text.length; i++) h = (h * 33 + text.charCodeAt(i)) % 4294967291; return `${text.length} ${h}` }
/** In the Swift app's page, which nothing outside can ask: it says what it holds of them, whenever that changes. */
export const backWatch = `(() => {
  if (navigator.userAgent.includes('Chrome')) return;
  const digest = ${digest}; let last = '';
  setInterval(() => { const v = localStorage.getItem('${BACK_KEY}'); const now = v === null ? 'none' : digest(v); if (now !== last) { last = now; console.log('[app-update-e2e] typed there: ' + now); } }, 1000);
})()`

/** `t`: what the run of the update has: step, until, events, answers, port, target, edition(), applied(), pageValue, pageSaid, goBackFile. */
export async function changeSteps(t, { version, failing, testCopy, byMenu, afterChange }) {
  const { step, until, events } = t
  const downloaded = (edition) => events('app_edition_downloaded').filter((l) => l.includes(`"edition":"${edition}"`)).length
  const starts = (edition) => events('app_update_configured').filter((l) => l.includes(`"edition":"${edition}"`)).length
  const swaps = (words) => t.applied(words)
  let before = { swift: starts('swift'), swapped: swaps('updated'), back: swaps('the old app is back') }

  await step(`the person changes to the app on Chromium ${version} in Settings`, async () => {
    await until('the other app to be downloaded and checked', 5 * 60_000, async () => downloaded('chromium') > 0)
    return events('app_edition_downloaded').at(-1).slice(0, 200)
  })
  if (failing) {
    await step('it does not start: the Swift app comes back and serves the console, and nothing tries it again', async () => {
      await until('the old app to be back', 5 * 60_000, async () => swaps('the old app is back') > before.back)
      await until('the Swift app to start again', 60_000, async () => starts('swift') > before.swift)
      if (t.edition() !== 'swift') throw new Error('the app in place is not the Swift one')
      await until('the console', 3 * 60_000, () => t.answers(t.port))
      await until('the app to know that it failed', 60_000, async () => events('app_other_edition').some((l) => l.includes('"didNotStart":"true"')))
      if (downloaded('chromium') !== 1) throw new Error('it was downloaded again')
      return ''
    })
    return
  }
  await step('it is in place, started, and serves the console', async () => {
    await until('the swap', 5 * 60_000, async () => swaps('updated') > before.swapped)
    if (t.edition() !== 'chromium') throw new Error('the app in place is not the one on Chromium')
    await until('it to look for updates', 60_000, async () => starts('chromium') > 0)
    await until('the console', 3 * 60_000, () => t.answers(t.port))
    return ''
  })
  await afterChange?.()
  if (testCopy) await step('words are typed there that the server never gets', async () => {
    await until('its page', 60_000, () => t.pageValue('document.readyState === "complete"'))
    await t.pageValue(`localStorage.setItem(${JSON.stringify(BACK_KEY)}, ${JSON.stringify(BACK_WORDS)}); true`)
    // A page hands its store over a moment later, and the menu's way back kills this one next.
    await new Promise((r) => setTimeout(r, 3000))
    if (t.pageSaid(`typed there: ${digest(BACK_WORDS)}`)) throw new Error('the Swift app had them before the way back')
    return `${BACK_WORDS.length} characters`
  })

  before = { swift: starts('swift'), swapped: swaps('updated') }
  await step(byMenu ? `the menu goes back${testCopy ? ' while the page is a dead one' : ''}` : 'the person goes back in Settings', async () => {
    if (testCopy) await until('its page', 60_000, () => t.pageValue('document.readyState === "complete"'))
    if (byMenu) {
      // Nothing comes back from a page like this one; the wait for it ends by itself.
      if (testCopy) await t.pageValue('setTimeout(() => { for (;;) {} }, 100); true')
      fs.writeFileSync(t.goBackFile, '')
    } else await until('the page to press', 60_000, () => t.pageValue(presser(false)))
    await until('the Swift app to be downloaded and checked', 5 * 60_000, async () => downloaded('swift') > 0)
    await until('the swap', 5 * 60_000, async () => swaps('updated') > before.swapped)
    if (t.edition() !== 'swift') throw new Error('the app in place is not the Swift one')
    await until('it to start', 60_000, async () => starts('swift') > before.swift)
    await until('the console', 3 * 60_000, () => t.answers(t.port))
    return ''
  })
  if (testCopy) await step('those words are in the Swift app, letter for letter', async () => {
    await until('them', 60_000, async () => t.pageSaid(`typed there: ${digest(BACK_WORDS)}`))
    return events('words_kept').at(-1)?.slice(0, 200) ?? ''
  })
  await step('and stays: nothing changes the app by itself', async () => {
    await new Promise((r) => setTimeout(r, 15_000))
    if (t.edition() !== 'swift' || downloaded('chromium') !== 1) throw new Error('the app was changed again with no one pressing')
    return ''
  })
}
