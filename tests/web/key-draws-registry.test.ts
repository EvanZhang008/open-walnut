/**
 * A key typed in a box draws its own box and what that box declared, nothing else. Three lists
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
import { BODIES, HOME_ROOTS, MAIN_LINE_REFS, WRAPPERS, atBase, backgroundSources, baseLine, boxFiles, drawnFrom, pluginApiHands, scanBackground, subscriptionsOf, type BackgroundScan } from '../helpers/key-draws-scan.ts'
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
 */
type KeyMeets = 'held' | 'own-box' | 'no-box' | 'restarts'
type KeyDraws = 'own' | 'unread' | readonly string[]
interface Registry {
  background: Record<string, Array<{ sites: number; key: KeyMeets; what: string; wrapper?: boolean }>>
  pluginApi: string[]
  boxes: Record<string, [boxes: number, draws: KeyDraws, why?: string]>
  reads: Record<string, { hooks: string[]; states: number }>
}
const ROOT = join(import.meta.dirname, '..', '..')
const REGISTRY_FILE = 'tests/web/key-draws-registry.json'
const REGISTRY = JSON.parse(readFileSync(join(ROOT, REGISTRY_FILE), 'utf8')) as Registry

const HOW_BACKGROUND = 'A draw started in the background is dropped and started again by every key typed while it runs, its components\' bodies once more ahead of the key\'s frame. Hold what it shows for the typing (useHeldWhileTyping or useTyping, web/src/hooks/useHeldWhileTyping.ts) and list it `held` in tests/web/key-draws-registry.json; or list why no key can meet it (`own-box`, `no-box`). A hook that starts one for each caller goes in WRAPPERS (tests/helpers/key-draws-scan.ts). Write the call under its own name: an alias, or the function handed on as a value, hides it from this scan.'
const HOW_BOX = 'Read what a key in the box writes: state of the component that draws it is `own`; anything a component that counts its draws reads (a parent\'s state, a context, a store) is listed by name with why. Then add the box to the sweep (tests/e2e/browser/typing-holds-list.spec.ts DECLARED) when it draws one. List it in tests/web/key-draws-registry.json.'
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
 *    holding one listed `restarts`.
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
  ]
}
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
    expect(boxSites().filter((s) => s.file === 'web/src/components/common/SearchField.tsx').length).toBe(1)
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
})
