/**
 * A key typed in a box draws its own box and what that box declared, nothing else. Four lists
 * hold that for the class, each read off the source, and kept in key-draws-registry.json so a
 * later change is compared with what the main line holds (a ratchet), not with a number here.
 *
 * 2026-12-17: in real use the keys over their 50 ms budget each named Home's two largest
 * components (MainPage, TodoPanel) as drawn between the key and its frame (`[budget] key over
 * budget`). No key wrote anything they read: a server write of the task list was being drawn in the
 * background, and React starts a background draw again behind every key typed while it runs. So a
 * component is drawn for a key in two ways, and each has its list:
 *
 *  1. `background`: every draw started in the background (startTransition, useTransition,
 *     useDeferredValue, a hidden <Activity>, a caller of a wrapper hook), in web/src and in the
 *     plugin pages kept in this repo, with what a key typed meanwhile does to it. `held` waits
 *     for the typing (web/src/hooks/useHeldWhileTyping.ts); the others say why a key cannot meet
 *     it, or own up to it (`restarts`).
 *  2. `boxes`: every text box of web/src, with what a key in it draws.
 *  3. `reads`: every hook the bodies of MainPage, TodoPanel and OrgPage call that can draw them
 *     again. A new one is a new way for a key, or for something that arrives while he types, to
 *     run that body.
 *  4. `timers`: everything the files of MainPage and TodoPanel, the files of the hooks their
 *     bodies call, and every file that arms a timer through laterWhenNotTyping (a helper the list
 *     hands its timers to) ask to run later (a timer, an interval, a frame, an idle slot), with
 *     what each does when it is due while he types. 2026-12-18, the typing spec's rounds in a browser: the
 *     list's new order, due 3 s after the held list was let go, drew the whole list 0.9 s into
 *     the next burst. `after-typing` lands only when he is not typing (laterWhenNotTyping,
 *     web/src/utils/typing-now.ts); the others say why they draw nothing, or own up to a draw.
 *
 * What this cannot see, so nobody takes green for more than it is:
 *  - an editor that makes its box outside JSX (the notes and Markdown editors, the file source
 *    editor, the terminal pane, the drawing canvas): counted in no list;
 *  - a retry after `lazy()` under Suspense: drawn in the background once per chunk and page load;
 *  - a new field of a hook already listed, and what a listed hook itself comes to read;
 *  - a helper around startTransition reached through a variable, and a plugin outside this repo
 *    (the plugin API hands a plugin all four, `pluginApi`);
 *  - a provider that pushes at once (notifications, system health, the Org threads store): not a
 *    background draw, yet each push runs every reader's body in a task a key waits behind;
 *  - a background draw started inside a library: the scan reads web/src and the plugin roots,
 *    never node_modules. The router is one (react-router-dom, mounted in web/src/main.tsx): by its
 *    documented behaviour, not read here, a page switch is drawn as a transition, so a key typed
 *    right after a switch starts that draw again;
 *  - `Activity` not written as a tag: `createElement(Activity, ...)`, or the name kept in a
 *    variable (`const Keep = Activity`). Only `<Activity` is counted, and the check for a name
 *    handed on as a value covers the three functions, not Activity;
 *  - a new hook that starts a background draw on its caller's value and is listed without
 *    `wrapper: true`: its file is red once and listed, and nothing asks for the flag, so its
 *    callers are never counted. The same for an exported plain function around startTransition
 *    that other files call;
 *  - a timer in a file that neither body's file nor a hook they call lives in: a child's own
 *    timer (it draws the child), a provider whose timer is not in the file of the hook that reads
 *    it, and every timer of the Org page; a wait written another way (a helper that keeps a bare
 *    timer of its own, `await` on a sleep, a library's); and whether a timer listed `no-draw` or `his-own`
 *    is one: that is the lister's reading of the source, as `held` is in the first list;
 *  - a box drawn through a component other than textarea, input, ChatInput and MicInput
 *    (tests/helpers/text-box-sites.ts): a library's input is no site, and for the repo's own
 *    wrappers the site is the wrapper's file, so a new caller changes no count though what a key
 *    draws is the caller's (SearchField's one row names two of its callers).
 *
 * Where the ratchet compares, and where it only prints (what it compares with: atBase in
 * tests/helpers/key-draws-scan.ts; each run prints the commit, or NOTHING COMPARED):
 *  - compares: a clone that holds a ref of the main line; a land's gate, on the dev host and on
 *    GitHub (the layer runner hands the tests the base it was given by name,
 *    scripts/test-layers.mjs; given none it hands none, and the ratchet finds where the branch
 *    left the main line itself); the full tiers of a push to main in push-gate.yml (a checkout
 *    of two commits: HEAD's first parent);
 *  - only prints: the two test jobs of ci.yml (a checkout of one commit: no parent, no ref of the
 *    main line). They pass having compared nothing. Every commit reaches the main line through a
 *    land's gate, which compares; ci.yml would need its workflow to fetch a base.
 *
 * What runs, not what is declared: tests/web/typing-holds-list-writes.test.ts (real React and the
 * real task store), its random twin, tests/web/typing-hold-wire.test.ts, and
 * tests/e2e/browser/typing-holds-list.spec.ts (every box on show on a heavy Home).
 *
 * To see all three as the source has them now: node tests/helpers/key-draws-scan.ts
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BODIES, HOME_ROOTS, MAIN_LINE_REFS, WRAPPERS, atBase, backgroundSources, baseLine, boxFiles, drawnFrom, pluginApiHands, scanBackground, scanTimers, subscriptionsOf, timerFiles, type BackgroundScan, type TimerScan } from '../helpers/key-draws-scan.ts'
import { boxSites, ownAttributes } from '../helpers/text-box-sites.ts'

/**
 * What a key typed while a background draw runs does to it:
 *  - held: nothing. What it shows waits for the typing to end (useHeldWhileTyping, useTyping).
 *  - own-box: it is the box's own answer (a search's results), started by the key.
 *  - no-box: nothing can be typed while it runs.
 *  - restarts: the key drops it and it starts again, its components' bodies once more. Known and
 *    left: each says what it draws and when. Fix one by holding it, then move it to `held`.
 * What a key in a file's boxes draws, of the components that count their draws (render-count.ts):
 *  - own: read at the source. The key writes state of the component that draws the box.
 *  - a list of names: read at the source. The key draws these, and why is beside it.
 *  - unread: not read box by box yet. The browser sweep types in each one it finds on show.
 * What a timer does when it is due while he types:
 *  - after-typing: nothing until the typing ends or reaches its bound (laterWhenNotTyping).
 *  - no-draw: it draws neither Home nor its task list. It sets no state of a component (the page
 *    itself, a ref, storage, the network), or state that neither of the two reads (a toast taken
 *    down: tests/web/notification-toast-home-draws.test.ts keeps them off the toast stack).
 *  - his-own: it draws, as part of the answer to what he just did (a drag, a press, a command, a
 *    held modifier), a moment after it.
 *  - own-box: it brings the answer to the keys of its own box, and must land while he types there.
 *  - left: it draws Home or its task list at a time that has nothing to do with him. Known and
 *    left: each says why. Fix one by landing it through laterWhenNotTyping, or by taking its
 *    readers off what it sets, then move it.
 */
type KeyMeets = 'held' | 'own-box' | 'no-box' | 'restarts'
type KeyDraws = 'own' | 'unread' | readonly string[]
type TimerDoes = 'after-typing' | 'no-draw' | 'his-own' | 'own-box' | 'left'
interface Registry {
  background: Record<string, Array<{ sites: number; key: KeyMeets; what: string; wrapper?: boolean }>>
  pluginApi: string[]
  boxes: Record<string, [boxes: number, draws: KeyDraws, why?: string]>
  reads: Record<string, { hooks: string[]; states: number }>
  /** Absent on a main line older than the list: nothing of it is compared there. */
  timers?: Record<string, Array<{ sites: number; key: TimerDoes; what: string }>>
}
const ROOT = join(import.meta.dirname, '..', '..')
const REGISTRY_FILE = 'tests/web/key-draws-registry.json'
const REGISTRY = JSON.parse(readFileSync(join(ROOT, REGISTRY_FILE), 'utf8')) as Registry

const HOW_BACKGROUND = 'A draw started in the background is dropped and started again by every key typed while it runs, its components\' bodies once more ahead of the key\'s frame. Hold what it shows for the typing (useHeldWhileTyping or useTyping, web/src/hooks/useHeldWhileTyping.ts) and list it `held` in tests/web/key-draws-registry.json; or list why no key can meet it (`own-box`, `no-box`). A hook that starts one for each caller goes in WRAPPERS (tests/helpers/key-draws-scan.ts). Write the call under its own name: an alias, or the function handed on as a value, hides it from this scan.'
const HOW_BOX = 'Read what a key in the box writes: state of the component that draws it is `own`; anything a component that counts its draws reads (a parent\'s state, a context, a store) is listed by name with why. Then add the box to the sweep (tests/e2e/browser/typing-holds-list.spec.ts DECLARED) when it draws one. List it in tests/web/key-draws-registry.json.'
const HOW_TIMER = 'What a timer sets is drawn when the timer is due, whatever he is doing then: between two of his keys, it runs the bodies of Home or its task list ahead of the key\'s frame. Land it through laterWhenNotTyping (web/src/utils/typing-now.ts) and list it `after-typing` in tests/web/key-draws-registry.json; or list why it draws nothing (`no-draw`), or what of his own it answers (`his-own`, `own-box`).'
const HOW_READ = 'A hook that can draw this component again is one more way for a key, or for something that arrives while he types, to run its body ahead of the key\'s frame. Check a key typed in any box changes nothing it returns; if a server push changes it, hold it for the typing or read only what the body needs. Then list it in tests/web/key-draws-registry.json.'

const sitesOf = (file: string, reg: Registry) => reg.background[file]?.reduce((n, e) => n + e.sites, 0)

/** What the background list has wrong for a scan: a file that starts one unlisted or with another count, a listed file that starts none, a spelling the scan cannot follow. */
function backgroundOff(scan: BackgroundScan, reg = REGISTRY): string[] {
  return [
    ...Object.entries(scan.sites).filter(([file, n]) => sitesOf(file, reg) !== n).map(([file, n]) => `${file}: ${n} in the source, ${sitesOf(file, reg) ?? 'none'} listed`),
    ...Object.keys(reg.background).filter((file) => !scan.sites[file]).map((file) => `${file}: listed, but starts none now: take it out`),
    ...scan.unreadable,
  ]
}
/** The same for the boxes. */
function boxesOff(found: Record<string, number>, reg = REGISTRY): string[] {
  return [
    ...Object.entries(found).filter(([file, n]) => reg.boxes[file]?.[0] !== n).map(([file, n]) => `${file}: ${n} in the source, ${reg.boxes[file]?.[0] ?? 'none'} listed`),
    ...Object.keys(reg.boxes).filter((file) => !found[file]).map((file) => `${file}: listed, but draws no box now: take it out`),
  ]
}
/**
 * What grew against the main line. `base` null: the registry is new there, nothing to compare.
 *  - a file newly `unread`, and one more box in a file that is `unread` (the label alone stayed
 *    the same for a new box in such a file: review r2);
 *  - a file that restarts more than it did;
 *  - one more draw in the background that is not `held`, over the whole list, whatever its label
 *    says: the label is a word, the count is not. A new one is held, or pays for itself by
 *    holding one listed `restarts`;
 *  - one more timer that draws and does not wait for the typing (`his-own`, `own-box`, `left`),
 *    over the whole list, the same way.
 */
function grewSince(base: Registry | null, reg = REGISTRY): string[] {
  if (!base) return []
  const restarts = (r: Registry, file: string) => (r.background[file] ?? []).filter((e) => e.key === 'restarts').reduce((n, e) => n + e.sites, 0)
  const notHeld = (r: Registry) => Object.values(r.background).flat().filter((e) => e.key !== 'held').reduce((n, e) => n + e.sites, 0)
  return [
    ...Object.entries(reg.boxes).filter(([file, [, draws]]) => draws === 'unread' && base.boxes[file]?.[1] !== 'unread').map(([file]) => `${file}: listed unread, and the main line does not hold it so. A new box is read before it is listed`),
    ...Object.entries(reg.boxes).filter(([file, [n, draws]]) => draws === 'unread' && base.boxes[file]?.[1] === 'unread' && n > base.boxes[file]![0]).map(([file, [n]]) => `${file}: ${n} boxes unread, ${base.boxes[file]![0]} on the main line. Read the file's boxes before one more is listed`),
    ...Object.keys(reg.background).filter((file) => restarts(reg, file) > restarts(base, file)).map((file) => `${file}: ${restarts(reg, file)} draws a key restarts, ${restarts(base, file)} on the main line. Hold the new one for the typing`),
    ...(notHeld(reg) > notHeld(base) ? [`${notHeld(reg)} draws in the background are not held for the typing, ${notHeld(base)} on the main line. Hold the new one, or hold one listed \`restarts\` in its place`] : []),
    // A main line older than the timers list holds none to compare with.
    ...(base.timers && timersNotWaiting(reg) > timersNotWaiting(base) ? [`${timersNotWaiting(reg)} timers draw without waiting for the typing, ${timersNotWaiting(base)} on the main line. Land the new one through laterWhenNotTyping, or one listed \`left\` in its place`] : []),
  ]
}
/** What the timers list has wrong for a scan: a file with another count than listed, one whose timers that wait for the typing are not as many as listed so, a listed file that asks for nothing now. */
function timersOff(scan: Record<string, TimerScan>, reg = REGISTRY): string[] {
  const listed = (file: string, key?: TimerDoes) => reg.timers?.[file]?.filter((e) => !key || e.key === key).reduce((n, e) => n + e.sites, 0)
  return [
    ...Object.entries(scan).filter(([file, at]) => listed(file) !== at.later).map(([file, at]) => `${file}: ${at.later} in the source, ${listed(file) ?? 'none'} listed`),
    ...Object.entries(scan).filter(([file, at]) => listed(file) === at.later && listed(file, 'after-typing') !== at.notTyping).map(([file, at]) => `${file}: ${at.notTyping} land through laterWhenNotTyping, ${listed(file, 'after-typing')} listed after-typing`),
    ...Object.keys(reg.timers ?? {}).filter((file) => !scan[file]).map((file) => `${file}: listed, but asks for nothing later now: take it out`),
  ]
}
/** The timers that draw and do not wait for the typing, under any label. */
const timersNotWaiting = (r: Registry) => Object.values(r.timers ?? {}).flat().filter((e) => e.key !== 'after-typing' && e.key !== 'no-draw').reduce((n, e) => n + e.sites, 0)
const withFile = (file: string, text: string) => ({ ...backgroundSources(), [file]: text })

describe('background draws: what a key typed meanwhile does to each', () => {
  const sources = backgroundSources()
  const scan = scanBackground(sources)

  it('finds them (the scan still works)', () => {
    expect(scan.sites['hooks/useTasks.ts']).toBe(2)
    expect(scan.sites['components/sessions/DraftPanelWarmup.tsx'], 'a hidden <Activity>').toBe(1)
    expect(Object.keys(scan.sites).length).toBeGreaterThanOrEqual(10)
    expect(Object.keys(sources).some((f) => f.startsWith('plugin-store/')), 'the plugin pages kept in this repo are read').toBe(true)
  })

  it('every file that starts one is listed with as many as it starts, in a spelling the scan can follow', () => {
    expect(backgroundOff(scan), HOW_BACKGROUND).toEqual([])
  })

  // Review r3 R3-M5: `held` was a word, and the ratchet counts only what is not listed so. A file
  // with a row listed held holds for the typing itself: it calls the hold, or reads the typing.
  // (That the draw it lists is the one held is still the lister's word; what runs is the tests
  // the header names.)
  it('a row listed held is in a file that holds for the typing', () => {
    const holds = (file: string, all: Record<string, string>) => /\buse(HeldWhileTyping|Typing)\(/.test(all[file] ?? '')
    const listedHeld = (reg: Registry) => Object.entries(reg.background).filter(([, rows]) => rows.some((e) => e.key === 'held')).map(([file]) => file)
    expect(listedHeld(REGISTRY).length).toBeGreaterThanOrEqual(3)
    expect(listedHeld(REGISTRY).filter((file) => !holds(file, sources)), 'listed held, and the file neither calls useHeldWhileTyping nor reads useTyping').toEqual([])
    // A new background draw listed held in a file that holds nothing is caught.
    const made = { ...sources, 'components/New.tsx': 'export function New() { startTransition(() => setRows(next)); }' }
    const more = { ...REGISTRY, background: { ...REGISTRY.background, 'components/New.tsx': [{ sites: 1, key: 'held', what: 'said to be held' }] } } as Registry
    expect(listedHeld(more).filter((file) => !holds(file, made))).toEqual(['components/New.tsx'])
  })

  it('each entry says what it draws, and a wrapper is one the scan follows to its callers', () => {
    for (const [file, entries] of Object.entries(REGISTRY.background)) {
      for (const e of entries) expect(e.what.length, `${file}: what it draws and when`).toBeGreaterThan(20)
      if (entries.some((e) => e.wrapper)) expect(WRAPPERS.some((w) => new RegExp(`\\bfunction\\s+${w}\\b`).test(sources[file] ?? '')), `${file}: listed as a wrapper, and none of WRAPPERS is defined in it`).toBe(true)
    }
    for (const w of WRAPPERS) {
      const home = Object.keys(sources).find((f) => new RegExp(`\\bexport function ${w}\\b`).test(sources[f]!))
      expect(home && REGISTRY.background[home]?.some((e) => e.wrapper), `${w}: its file is listed as a wrapper`).toBe(true)
    }
  })

  it('the plugin API hands a plugin exactly what is listed', () => {
    expect(pluginApiHands().sort(), 'packages/plugin-api/src/react.ts: what a plugin outside this repo starts with these is seen by no scan').toEqual([...REGISTRY.pluginApi].sort())
  })

  it('what the list holds for typing does read the typing', () => {
    const typingReaders = [...drawnFrom(['hooks/useTasks.ts', 'contexts/TasksContext.tsx'])]
    expect(typingReaders).toContain('hooks/useHeldWhileTyping.ts')
    expect(typingReaders).toContain('utils/typing-now.ts')
  })

  // Each spelling a new member can arrive in, handed to the same scan: it is red.
  describe('a new one is red, however it is spelled', () => {
    const NEW = 'components/made-up/NewPanel.tsx'
    const red = (file: string, text: string) => backgroundOff(scanBackground(withFile(file, text)))
    it.each([
      ['a plain call in a new file', NEW, `import { startTransition } from 'react';\nexport const go = () => startTransition(() => {});`, `${NEW}: 1 in the source, none listed`],
      ['React.startTransition', NEW, `import React from 'react';\nexport const go = () => React.startTransition(() => {});`, `${NEW}: 1 in the source, none listed`],
      ['under another name', NEW, `import { startTransition as later } from 'react';\nexport const go = () => later(() => {});`, `${NEW}: startTransition imported as later`],
      ['handed on as a value', NEW, `import { startTransition } from 'react';\nexport const go = (p: Promise<void>) => p.then(startTransition);`, `${NEW}: startTransition handed on as a value`],
      ['a transition\'s own start, under any name, each call of it', NEW, `import { useTransition } from 'react';\nexport function useGo() { const [busy, go] = useTransition(); return () => { go(() => {}); go(() => {}); }; }`, `${NEW}: 3 in the source, none listed`],
      ['a deferred value', NEW, `import { useDeferredValue } from 'react';\nexport const useSlow = (v: string) => useDeferredValue(v);`, `${NEW}: 1 in the source, none listed`],
      ['a hidden <Activity>', NEW, `import { Activity } from 'react';\nexport const Warm = () => <Activity mode="hidden"><i /></Activity>;`, `${NEW}: 1 in the source, none listed`],
      ['a new caller of a wrapper hook', NEW, `import { useDeferredQuery } from '@/hooks/useDeferredQuery';\nexport const useQ = (q: string) => useDeferredQuery(q);`, `${NEW}: 1 in the source, none listed`],
      ['a plugin page in this repo', 'plugin-store/made-up/src/web/Page.tsx', `import { startTransition } from '@open-walnut/plugin-api/react';\nexport const go = () => startTransition(() => {});`, 'plugin-store/made-up/src/web/Page.tsx: 1 in the source, none listed'],
    ])('%s', (_what, file, text, says) => {
      expect(red(file, text)).toContain(says)
    })

    it('one more in a file already listed, and one taken out for another kind', () => {
      const file = 'components/tasks/TodoPanel.tsx'
      expect(red(file, `${sources[file]}\nexport const useMore = (q: string) => useDeferredQuery(q);`)).toContain(`${file}: 6 in the source, 5 listed`)
    })

    it('a call named in a comment is prose', () => {
      expect(red(NEW, '// startTransition(() => {}) was here once\n/* <Activity mode="hidden"> */\nexport const x = 1;')).toEqual([])
    })
  })
})

describe('timers of Home and its task list: what each does when it is due while he types', () => {
  const sources = backgroundSources()
  const scan = scanTimers(sources)
  const PANEL = 'components/tasks/TodoPanel.tsx'

  it('finds them (the scan still works)', () => {
    const files = timerFiles(sources)
    expect(files).toContain('pages/MainPage.tsx')
    expect(files).toContain(PANEL)
    expect(files, 'the file of a hook Home calls').toContain('pages/useHomeKeyboard.ts')
    expect(files, 'the file of a hook both call').toContain('contexts/notifications/notification-context.ts')
    // The provider's own timer takes a toast down; neither body reads what it sets any more.
    expect(files, 'the notification provider is not a file of theirs').not.toContain('contexts/notifications/NotificationProvider.tsx')
    expect(files, 'a helper that arms its timers through laterWhenNotTyping').toContain('components/tasks/grace-fade.ts')
    expect(files, 'where laterWhenNotTyping is defined is not a caller of it').not.toContain('utils/typing-now.ts')
    expect(scan[PANEL]!.later).toBeGreaterThanOrEqual(15)
    expect(scan['pages/MainPage.tsx']!.later).toBeGreaterThanOrEqual(8)
  })

  // Review r4 B3: a pattern for each hook of the two bodies, each tried on every source file, was
  // 5 s a call on a loaded host, and this file made some 13 calls: a minute, with single tests
  // near the quick tier's 15 s. Counted here as walks over the sources, not as time.
  it('the files are found in one walk over the sources, and the same sources are not walked again', () => {
    let walks = 0
    const counted = new Proxy({ ...sources }, { ownKeys(target) { walks++; return Reflect.ownKeys(target) } })
    const files = timerFiles(counted)
    expect(walks).toBe(1)
    expect(files).toEqual(timerFiles(sources))
    expect(timerFiles(counted), 'asked again: the answer it gave').toBe(files)
    scanTimers(counted)
    expect(walks).toBe(1)
  })

  it('every file is listed with as many as it asks for, and with as many that wait for the typing', () => {
    expect(timersOff(scan), HOW_TIMER).toEqual([])
    for (const [file, entries] of Object.entries(REGISTRY.timers ?? {})) for (const e of entries) expect(e.what.length, `${file}: what it sets and when`).toBeGreaterThan(20)
  })

  // What the browser showed drawn inside a burst (the header's list 4), and the timers of the same
  // kind beside it: named, so a rewrite that takes one back to a bare timer is said in words.
  it('the list\'s delayed order and the grace batch land through laterWhenNotTyping', () => {
    const src = sources[PANEL]!
    expect(src).toMatch(/return laterWhenNotTyping\(\(\) => stableSortUpdate\(newOrder\), 3000\);/)
    expect(src).not.toMatch(/setTimeout\(\(\) => stableSortUpdate\(/)
    // The grace batch's two steps are armed as one (grace-fade.ts), so the rows leave only once
    // the fade has had its time. Armed side by side by the panel itself, both landed with the
    // news of his pause and the fade never played (review r4 B2). What the two do together is
    // tests/web/grace-fade.test.ts; this is only that the panel arms them that way and no other.
    expect(src).toMatch(/graceTimersRef\.current = fadeThenLeave\(graceDeadlineRef\.current - Date\.now\(\), EXIT_ANIM_MS \+ EXIT_SLACK_MS, /)
    expect(src, 'the panel arms no grace timer of its own').not.toMatch(/grace\w*Ref\.current = (?:laterWhenNotTyping|setTimeout|window\.setTimeout)\(/)
    const helper = sources['components/tasks/grace-fade.ts'] ?? ''
    expect(helper, 'the rows\' leaving is armed from inside the fade\'s own callback').toMatch(/laterWhenNotTyping\(\(\) => \{\s*fade\(\);\s*if \(!dropped\) dropLeave = laterWhenNotTyping\(leave, lasts\);\s*\}, left - lasts\)/)
    expect(helper).not.toMatch(/\bsetTimeout\(/)
    expect(sources['utils/typing-now.ts']).toMatch(/export function laterWhenNotTyping\(land: \(\) => void, ms: number\): \(\) => void \{/)
  })

  describe('a new one is red, however it comes', () => {
    const red = (made: Record<string, string>, reg = REGISTRY) => timersOff(scanTimers({ ...sources, ...made }), reg)

    it.each([
      ['a timer', 'setTimeout(() => setOpen(false), 5_000)'],
      ['a timer of the window', 'window.setTimeout(() => setOpen(false), 5_000)'],
      ['a clock', 'setInterval(() => setNow(Date.now()), 60_000)'],
      ['a frame', 'requestAnimationFrame(() => setShown(true))'],
      ['an idle slot', 'requestIdleCallback(() => setReady(true))'],
      ['the app\'s own after-paint', 'afterPaintOrSoon(() => setReady(true))'],
    ])('%s in the task list\'s file', (_what, call) => {
      expect(red({ [PANEL]: `${sources[PANEL]}\nexport const later = () => { ${call}; };\n` })).toContain(`${PANEL}: ${scan[PANEL]!.later + 1} in the source, ${scan[PANEL]!.later} listed`)
    })

    it('a clock in a new hook that Home\'s body calls', () => {
      const page = 'pages/MainPage.tsx'
      const opens = sources[page]!.split('\n').find((l) => BODIES.MainPage.opens.test(l))!
      const made = {
        [page]: sources[page]!.replace(opens, `${opens}\n  const minute = useMadeUpMinute();`),
        'hooks/useMadeUpMinute.ts': 'export function useMadeUpMinute() { const [n, set] = useState(0); useEffect(() => { const id = setInterval(() => set((v) => v + 1), 60_000); return () => clearInterval(id); }, []); return n; }',
      }
      expect(red(made)).toContain('hooks/useMadeUpMinute.ts: 1 in the source, none listed')
    })

    it('a timer armed through laterWhenNotTyping in a helper that is neither body\'s file nor a hook\'s', () => {
      expect(red({ 'components/tasks/made-up-steps.ts': 'export const soon = (land: () => void) => laterWhenNotTyping(land, 5_000);\n' })).toContain('components/tasks/made-up-steps.ts: 1 in the source, none listed')
      // Named in a comment only, it is prose.
      expect(red({ 'components/tasks/made-up-steps.ts': '// laterWhenNotTyping(land, 5_000) was here once\nexport const soon = 1;\n' })).toEqual([])
    })

    it('one that waits for the typing listed as it is, and one listed so that does not wait', () => {
      const more = { [PANEL]: `${sources[PANEL]}\nexport const later = () => laterWhenNotTyping(() => {}, 5_000);\n` }
      const listed = JSON.parse(JSON.stringify(REGISTRY)) as Registry
      listed.timers![PANEL]!.find((e) => e.key === 'after-typing')!.sites += 1
      expect(red(more, listed)).toEqual([])
      // The same row, and the source still as it is: a bare timer called `after-typing`.
      listed.timers![PANEL]!.find((e) => e.key === 'no-draw')!.sites -= 1
      const waits = scan[PANEL]!.notTyping
      expect(red({}, listed)).toContain(`${PANEL}: ${waits} land through laterWhenNotTyping, ${waits + 1} listed after-typing`)
    })

    it('a timer named in a comment is prose, and a listed file that asks for nothing is said', () => {
      expect(red({ [PANEL]: `${sources[PANEL]}\n// setTimeout(() => setOpen(false), 5_000) was here once\n` })).toEqual([])
      expect(red({ 'hooks/useUrlSync.ts': 'export function useUrlSync() { return null; }' })).toContain('hooks/useUrlSync.ts: listed, but asks for nothing later now: take it out')
    })
  })
})

describe('every text box says what a key in it draws', () => {
  const found = boxFiles()
  const home = drawnFrom(HOME_ROOTS)
  const counted = new Set(Object.values(backgroundSources()).flatMap((src) => [...src.matchAll(/\bcountRender\('(\w+)'\)/g)].map((m) => m[1]!)))

  it('finds them (the scan still works)', () => {
    for (const f of ['components/chat/ChatInput.tsx', 'components/sessions/SessionPanel.tsx', 'components/tasks/TodoPanel.tsx', 'components/sessions/DraftSessionPanel.tsx']) expect(home, `${f} is reached from Home`).toContain(f)
    expect(Object.keys(found).filter((f) => home.has(f)).length, 'box files on Home\'s screen').toBeGreaterThan(40)
    expect(Object.keys(found).some((f) => f.startsWith('components/org/')), 'the Org page\'s boxes are in the list too').toBe(true)
    expect(counted.has('MainPage') && counted.has('TodoPanel'), 'the components that count their draws are read off the source').toBe(true)
  })

  it('every file with a box is listed, with as many boxes as it has', () => {
    expect(boxesOff(found), HOW_BOX).toEqual([])
    expect(boxesOff({ ...found, 'components/made-up/NewBox.tsx': 1 }), 'a new file with a box').toContain('components/made-up/NewBox.tsx: 1 in the source, none listed')
  })

  // Review r1 B2: `type="button"` of a button handed to the search field read as the field's own.
  it('a box whose tag holds another element is still a box: the app\'s search field', () => {
    const tag = '<MicInput value={value} after={<button type="button" onClick={() => clear()}>x</button>} />'
    expect(ownAttributes(tag)).not.toContain('type="button"')
    // Two boxes: the search field's MicInput, and the plain <input> of its twin with no mic.
    expect(boxSites().filter((s) => s.file === 'web/src/components/common/SearchField.tsx').length).toBe(2)
    expect(home.has('components/common/SearchField.tsx'), 'and Home draws it (the task search)').toBe(true)
    expect(REGISTRY.boxes['components/common/SearchField.tsx']?.[1]).toEqual(['TodoPanel', 'TaskRowBody'])
  })

  it('a box that draws a counted component names it and says why', () => {
    for (const [file, [, draws, why]] of Object.entries(REGISTRY.boxes)) {
      if (typeof draws === 'string') continue
      expect(draws.length, file).toBeGreaterThan(0)
      for (const name of draws) expect(counted.has(name), `${file}: ${name} counts no draws (utils/render-count.ts countRender)`).toBe(true)
      expect(why, `${file}: why a key draws ${draws.join(', ')}`).toBeTruthy()
      // Home whole is never a box's to draw.
      expect(draws.filter((n) => n === 'MainPage'), `${file}: no key draws Home whole`).toEqual([])
    }
  })
})

describe('what the largest page bodies read', () => {
  for (const [name, at] of Object.entries(BODIES)) {
    it(`${name}: every hook that can draw it again is listed`, () => {
      const now = subscriptionsOf(at.file, at.opens)
      const listed = REGISTRY.reads[name]!
      expect(now.hooks.filter((h) => !listed.hooks.includes(h)), `${name} reads something new. ${HOW_READ}`).toEqual([])
      expect(listed.hooks.filter((h) => !now.hooks.includes(h)), `${name} no longer calls these: take them out`).toEqual([])
      expect(now.states, `${name} keeps a different number of states of its own. A new one: check no key typed in a box sets it (a box keeps its words in its own component), then set the number`).toBe(listed.states)
    })
  }

  it('the scan reads a body, not the whole file, and sees a context read with use()', () => {
    expect(subscriptionsOf(BODIES.MainPage.file, BODIES.MainPage.opens).hooks).toContain('useTasksContext')
    expect(subscriptionsOf(BODIES.TodoPanel.file, BODIES.TodoPanel.opens).hooks).not.toContain('useTasksContext')
    const body = 'export function MainPage() {\n  const live = use(TasksContext);\n  const [a] = useState(0);\n  return null;\n}\n'
    expect(subscriptionsOf('made-up.tsx', BODIES.MainPage.opens, body)).toEqual({ hooks: ['use(TasksContext)'], states: 1 })
  })
})

/**
 * The ratchet. What is still unread, what a key still restarts, and how many background draws are
 * not held may only shrink, and that is judged against the registry where this change started: a
 * number pinned in this file could be raised by the change that needed it raised (review r1).
 * Every run prints the commit it compared with. A run that was named a base it cannot read fails,
 * and so does one whose base holds the registry and gives no text for it (review r3 R3-M4: that
 * read as "new there" and printed "compared with"); a checkout with no commit to compare with
 * judges nothing and says so (the header lists where).
 */
describe('what is unread, what restarts and what is not held only shrink', () => {
  const before = atBase(REGISTRY_FILE)
  const base = before.text ? JSON.parse(before.text) as Registry : null

  it('against the main line', () => {
    console.info(`[key-draws-registry] ${baseLine(REGISTRY_FILE, before)}`)
    expect(before.unreadable, 'the ratchet would compare nothing: this run was named a base (WALNUT_DIFF_BASE) and no commit of that name is here (fetch it, or name one that is here), or the base holds the registry and git gave no text for it').toBeNull()
    expect(grewSince(base), 'only what the main line already lists so may stay so').toEqual([])
  })

  // What the ratchet compares with, on a made-up clone: `git` answers from a table, '' for the rest.
  describe('the commit it compares with', () => {
    const clone = (answers: Record<string, string>) => (args: string[]) => answers[args.join(' ')] ?? ''
    const FILE = 'tests/web/key-draws-registry.json'
    const holds = (commit: string) => ({ [`ls-tree --name-only ${commit} -- ${FILE}`]: FILE, [`show ${commit}:${FILE}`]: `{"at":"${commit}"}` })

    it('the base a run was named: where HEAD left it, and the commit itself where the clone is too shallow to say', () => {
      const land = clone({ 'rev-parse HEAD': 'head', 'rev-parse --verify --quiet HEAD^': 'parent', 'rev-parse --verify --quiet HEAD^^{commit}': 'parent', 'merge-base HEAD parent': 'parent', ...holds('parent') })
      expect(atBase(FILE, land, 'HEAD^')).toMatchObject({ commit: 'parent', text: '{"at":"parent"}', unreadable: null })
      const shallow = clone({ 'rev-parse HEAD': 'head', 'rev-parse --verify --quiet abc^{commit}': 'abc', ...holds('abc') })
      expect(atBase(FILE, shallow, 'abc')).toMatchObject({ commit: 'abc', text: '{"at":"abc"}' })
    })

    it('a base that was named and is not here is said, never passed over for a ref', () => {
      const gone = clone({ 'rev-parse HEAD': 'head', 'merge-base HEAD origin/main': 'fork', ...holds('fork') })
      const read = atBase(FILE, gone, 'no-such-commit')
      expect(read).toMatchObject({ commit: null, text: null, unreadable: 'no-such-commit' })
      expect(baseLine(FILE, read)).toBe('NOTHING COMPARED: WALNUT_DIFF_BASE=no-such-commit names no commit here')
    })

    it('where HEAD left the first ref of the main line that is here', () => {
      const dev = clone({ 'rev-parse HEAD': 'head', 'merge-base HEAD upstream/main': 'fork', 'merge-base HEAD origin/main': 'older', ...holds('fork') })
      const read = atBase(FILE, dev, null)
      expect(read).toMatchObject({ commit: 'fork', from: 'where HEAD left upstream/main', text: '{"at":"fork"}' })
      expect(baseLine(FILE, read)).toBe(`compared with ${FILE} at fork (where HEAD left upstream/main)`)
      expect(MAIN_LINE_REFS[0], 'this host\'s own ref of the main line is tried first').toBe('refs/trunk/main')
    })

    // A run of the main line itself compared the registry with itself (review r2 R2-N1).
    it('HEAD on the main line, or no ref of it here: HEAD\'s first parent', () => {
      const onMain = clone({ 'rev-parse HEAD': 'head', 'rev-parse --verify --quiet HEAD^': 'parent', 'merge-base HEAD origin/main': 'head', ...holds('parent'), ...holds('head') })
      expect(atBase(FILE, onMain, null)).toMatchObject({ commit: 'parent', from: 'the first parent of HEAD (HEAD is on origin/main)' })
      const bySha = clone({ 'rev-parse HEAD': 'head', 'rev-parse --verify --quiet HEAD^': 'parent', ...holds('parent') })
      expect(atBase(FILE, bySha, null)).toMatchObject({ commit: 'parent', from: 'the first parent of HEAD (no ref of the main line is here)' })
      const asHead = clone({ 'rev-parse HEAD': 'head', 'rev-parse --verify --quiet HEAD^': 'parent', 'rev-parse --verify --quiet HEAD^{commit}': 'head', 'merge-base HEAD head': 'head', ...holds('parent') })
      expect(atBase(FILE, asHead, 'HEAD').commit, 'named HEAD itself').toBe('parent')
    })

    // Review r3 R3-M4: the tree held the file and `git show` gave nothing.
    it('a file the base holds and git gives no text for is said, never passed over as new there', () => {
      const dev = clone({ 'rev-parse HEAD': 'head', 'merge-base HEAD origin/main': 'fork', [`ls-tree --name-only fork -- ${FILE}`]: FILE })
      const read = atBase(FILE, dev, null)
      expect(read).toMatchObject({ commit: 'fork', text: null, unreadable: `fork:${FILE}` })
      expect(baseLine(FILE, read)).toBe(`NOTHING COMPARED: fork (where HEAD left origin/main) holds ${FILE} and git gave no text for it`)
    })

    it('a checkout of one commit compares nothing and says so; a commit without the file is the first land', () => {
      const one = atBase(FILE, clone({ 'rev-parse HEAD': 'head' }), null)
      expect(one).toMatchObject({ commit: null, text: null, unreadable: null })
      expect(baseLine(FILE, one)).toMatch(/^NOTHING COMPARED: no ref of the main line is here, and HEAD has no parent in this clone \(tried refs\/trunk\/main, upstream\/main, origin\/main, main\)$/)
      const first = atBase(FILE, clone({ 'rev-parse HEAD': 'head', 'merge-base HEAD main': 'fork' }), null)
      expect(first).toMatchObject({ commit: 'fork', text: null })
      expect(baseLine(FILE, first)).toBe(`fork (where HEAD left main) holds no ${FILE}: it is new there, nothing to compare`)
    })
  })

  it('a file newly listed unread, and one more restart, are red', () => {
    const clone = () => JSON.parse(JSON.stringify(REGISTRY)) as Registry
    const fewer = clone()
    delete fewer.boxes['components/chat/EmptyChatStart.tsx']
    const unreadNow = Object.entries(REGISTRY.boxes).find(([, [, draws]]) => draws === 'unread')![0]
    fewer.boxes[unreadNow] = [1, 'own']
    expect(grewSince(fewer).some((line) => line.startsWith(`${unreadNow}: listed unread`))).toBe(true)
    const calmer = clone()
    calmer.background['components/sessions/SessionChatHistory.tsx'] = [{ sites: 1, key: 'held', what: 'held on the main line' }]
    expect(grewSince(calmer)).toContain('components/sessions/SessionChatHistory.tsx: 1 draws a key restarts, 0 on the main line. Hold the new one for the typing')
    expect(grewSince(clone()), 'the same as the main line').toEqual([])
    expect(grewSince(null), 'new on the main line').toEqual([])
  })

  // Review r2 R2-N1: neither moved a label, so neither was seen.
  it('one more box in a file still unread, and one more draw that is not held under any label, are red', () => {
    const clone = () => JSON.parse(JSON.stringify(REGISTRY)) as Registry
    const [unread, [boxes]] = Object.entries(REGISTRY.boxes).find(([, [, draws]]) => draws === 'unread')!
    const moreHere = clone()
    moreHere.boxes[unread] = [boxes + 1, 'unread']
    expect(grewSince(REGISTRY, moreHere)).toContain(`${unread}: ${boxes + 1} boxes unread, ${boxes} on the main line. Read the file's boxes before one more is listed`)
    // A new draw listed as its box's own answer: no file restarts more, and the count still grew.
    const oneMore = clone()
    oneMore.background['components/New.tsx'] = [{ sites: 1, key: 'own-box', what: 'a new search' }]
    const lines = grewSince(REGISTRY, oneMore)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^\d+ draws in the background are not held for the typing, \d+ on the main line\./)
    // Paid for by holding one that restarts: the count is as it was.
    const paid = JSON.parse(JSON.stringify(oneMore)) as Registry
    const [file, entries] = Object.entries(paid.background).find(([, es]) => es.some((e) => e.key === 'restarts' && e.sites === 1))!
    paid.background[file] = entries.map((e) => (e.key === 'restarts' && e.sites === 1 ? { ...e, key: 'held' as const } : e))
    expect(grewSince(REGISTRY, paid)).toEqual([])
    // A new one that is held grows nothing.
    const held = clone()
    held.background['components/New.tsx'] = [{ sites: 1, key: 'held', what: 'held for the typing' }]
    expect(grewSince(REGISTRY, held)).toEqual([])
  })

  it('one more timer that draws without waiting for the typing is red, under any label', () => {
    const clone = () => JSON.parse(JSON.stringify(REGISTRY)) as Registry
    for (const key of ['his-own', 'own-box', 'left'] as const) {
      const more = clone()
      more.timers!['hooks/useNew.ts'] = [{ sites: 1, key, what: 'a new timer that draws' }]
      const lines = grewSince(REGISTRY, more)
      expect(lines, key).toHaveLength(1)
      expect(lines[0]).toMatch(/^\d+ timers draw without waiting for the typing, \d+ on the main line\./)
    }
    // One that waits, one that draws nothing, and one paid for by landing a `left` one: nothing grew.
    for (const key of ['after-typing', 'no-draw'] as const) {
      const fine = clone()
      fine.timers!['hooks/useNew.ts'] = [{ sites: 1, key, what: 'a new timer' }]
      expect(grewSince(REGISTRY, fine), key).toEqual([])
    }
    const paid = clone()
    paid.timers!['hooks/useNew.ts'] = [{ sites: 1, key: 'his-own', what: 'a new timer that draws' }]
    const [file, entries] = Object.entries(paid.timers!).find(([, es]) => es.some((e) => e.key === 'left' && e.sites === 1))!
    paid.timers![file] = entries.map((e) => (e.key === 'left' ? { ...e, key: 'after-typing' as const } : e))
    expect(grewSince(REGISTRY, paid)).toEqual([])
    // A main line from before the list: it holds no timers to compare with.
    const older = clone()
    delete older.timers
    expect(grewSince(older)).toEqual([])
  })
})
