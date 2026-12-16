/**
 * Every place in web/src that applies the address on a Back or Forward says what it does with a
 * landing of the phone layers' own history steps (usePhoneOverlayHistory.ts: a layer's close, the
 * unwind as the window widens past phone width): a raw popstate listener, and a router POP read
 * through useNavigationType. Such a landing is bookkeeping, not the user's Back: the entry it lands
 * on carries the address the page had when the first layer opened. A reader that applies the
 * address skips it: a popstate listener with isPhoneOverlayLanding(event), a router POP with
 * lastPopIsPhoneOverlayLanding() (2026-12-15: Home's address sync read the unwind as a Back and
 * opened a task's detail over the session, files-changed-ask-here.spec.ts:650; the Notes page
 * opened `?path=` on such a POP).
 *
 * Not seen here: a page that applies a param from a plain effect on the router's search or
 * location, never asking whether it was a Back. Such a page reads every change alike, the
 * layers' own landings included; it should ask, and so join this list.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../../web/src')

/** A raw popstate listener (addEventListener or onpopstate) or a router POP (useNavigationType). */
const BACK_READER = /addEventListener\(\s*['"`]popstate['"`]|\bonpopstate\b|\buseNavigationType\(|NavigationType\.Pop\b|['"`]POP['"`]/
/** Skips the layers' own landing: the event's question, or the last popstate's for a router POP. */
const SKIPS_LANDING = /\b(?:isPhoneOverlayLanding|lastPopIsPhoneOverlayLanding)\(/

/** Readers that apply the address (focus, columns, a note) as the user's step: each skips the layers' landings. */
const APPLIES_ADDRESS: Record<string, string> = {
  'hooks/useUrlSync.ts': 'Home applies ?task= and the session columns of a Back or Forward',
  'pages/NotesPage.tsx': 'Notes opens ?path= or ?attachment= on a router POP',
}
/** Readers that do not apply the address, with why a landing of the layers' own steps is harmless there. */
const OTHER: Record<string, string> = {
  'hooks/usePhoneOverlayHistory.ts': 'the store itself: it counts its own landings',
  'hooks/useSearchParamsNow.ts': 'ends an optimistic pick, so the params shown are the router\'s again',
  'utils/page-switch-latency.ts': 'measures page moves; it changes nothing',
  'main.tsx': 'notes a popstate during the first mount so the router can catch up on the address',
  'components/common/useNotificationLetters.ts': 'takes back a letter only when the entry it lands on saved one for that same path',
  'pages/MainPage.tsx': 'waits for the asks drawer\'s own back to land before it navigates',
}

function files(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...files(p))
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.(test|spec)\.tsx?$/.test(e.name)) out.push(p)
  }
  return out
}

describe('back readers and the phone layers\' own landings', () => {
  const reading = files(ROOT)
    .filter((f) => BACK_READER.test(fs.readFileSync(f, 'utf8')))
    .map((f) => path.relative(ROOT, f).split(path.sep).join('/'))

  it('every place that reads a Back or Forward is listed with what it does with a landing', () => {
    const unlisted = reading.filter((f) => !(f in APPLIES_ADDRESS) && !(f in OTHER))
    expect(unlisted, 'list each new popstate listener or router POP reader in APPLIES_ADDRESS or OTHER with why').toEqual([])
    const gone = [...Object.keys(APPLIES_ADDRESS), ...Object.keys(OTHER)].filter((f) => !reading.includes(f))
    expect(gone, 'a listed file no longer reads a Back or Forward: remove it').toEqual([])
  })

  it('a reader that applies the address skips the layers\' own landings', () => {
    const missing = Object.keys(APPLIES_ADDRESS).filter((f) => !SKIPS_LANDING.test(fs.readFileSync(path.join(ROOT, f), 'utf8')))
    expect(missing).toEqual([])
  })
})
