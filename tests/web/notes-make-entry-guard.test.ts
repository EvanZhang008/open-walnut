/**
 * No note is made for a name the page did not find, while the page cannot know that no note has it.
 *
 * Why (2026-12-26): while the server indexes the notes, the page's list of them is made from the files,
 * so a note is in it by its file name and not by its title. A link written with the title was drawn as
 * "no note here", and a click on it opened an empty page whose first words made a second note of that
 * name. "It looks absent" had been taken for "it is absent".
 *
 * The class: every way to make a note for a name that was not found. Each is found from the source and
 * must stand in ENTRIES with how it knows; a new one fails here until it does. The ones that go by the
 * notes list ask resolveWikiLinkTarget, which answers 'unresolved' for a whole list only, and each is
 * drawn below with a list of both kinds.
 *
 * What the scan knows is spelling: createNote and saveNoteContent (called, renamed by an import, or taken off
 * an object), an api call to a note's address, createPathsRef.current.set, a `mayCreate` property,
 * openPopout('note', { create }), onCreateNew(...), and onCreate(...) under components/notes. It does not see
 * openPopout with its parameters in a variable, a pop-out address written by hand (view=note&create=1), or an
 * offer handed on under another name.
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, type ComponentType } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const api = vi.hoisted(() => ({ list: null as unknown, asked: 0, events: new Map<string, Array<() => void>>() }))
vi.mock('../../web/src/api/client', async (orig) => ({
  ...(await orig<object>()),
  apiGet: async (url: string) => {
    if (url === '/api/notes-v2/list') { api.asked += 1; return api.list }
    return { results: [], tags: [] }
  },
}))
vi.mock('../../web/src/api/ws', () => ({
  wsClient: {
    state: 'connected', offEvent: () => {}, onConnectionChange: () => {}, offConnectionChange: () => {},
    onEvent: (name: string, cb: () => void) => { api.events.set(name, [...(api.events.get(name) ?? []), cb]) },
  },
}))
vi.mock('../../web/src/hooks/useOverlayLayer', () => ({ useOverlayLayer: () => {} }))
vi.mock('../../web/src/hooks/useModalOverlay', () => ({ useModalOverlay: () => {} }))
vi.mock('../../web/src/components/common/MicButton', () => ({ MicButton: () => null }))
vi.mock('../../web/node_modules/react-dom/index.js', async (orig) => ({ ...(await orig<object>()), createPortal: (el: unknown) => el }))

/** The note "Rose garden", in rg-1.md, as the server lists it from its index and from the files. */
const WHOLE = { notes: [{ id: 'n_rose', title: 'Rose garden', path: 'plants/rg-1.md', name: 'rg-1' }] }
const FROM_FILES = { notes: [{ id: '', title: 'rg-1', path: 'plants/rg-1.md', name: 'rg-1' }], unfinished: 'indexing' }
/** After a start, until the server has looked for files changed while it was down. */
const SCANNING = { notes: [{ id: 'n_shed', title: 'Shed', path: 'shed.md', name: 'shed' }], unfinished: 'scanning' }
/** Its title cannot be its file's name. */
const SLASHED = { id: 'n_tcp', title: 'TCP/IP notes', path: 'work/TCP-IP notes.md', name: 'TCP-IP notes' }
const listOf = (body: { notes: unknown[]; unfinished?: string }) => ({ notes: body.notes, unfinished: body.unfinished ?? null })

let dom: ReturnType<typeof parseHTML>
let host: HTMLElement
let root: ReturnType<typeof createRoot> | null

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetModules()
  dom = parseHTML('<!doctype html><html><body><div id="host"></div></body></html>')
  const g = globalThis as Record<string, unknown>
  Object.assign(dom.window, { matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }), setTimeout, clearTimeout, innerWidth: 1000 })
  g.window = dom.window; g.document = dom.document; g.HTMLElement = dom.HTMLElement; g.Element = dom.Element; g.Node = dom.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
  Object.assign(dom.Element.prototype, { scrollIntoView: () => {} })
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
  Object.defineProperty(dom.document, 'visibilityState', { value: 'visible', configurable: true })
  host = dom.document.getElementById('host') as unknown as HTMLElement
  root = createRoot(host)
  Object.assign(api, { list: FROM_FILES, asked: 0, events: new Map() })
})
afterEach(async () => {
  if (root) await act(async () => { root!.unmount() })
  root = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const draw = (component: unknown, props: Record<string, unknown>) =>
  act(async () => { root!.render(createElement(component as ComponentType<any>, props)) })
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const words = () => (host.textContent ?? '').replace(/\s+/g, ' ')
const press = (type: string, init: Record<string, unknown> = {}) =>
  act(async () => { dom.document.dispatchEvent(Object.assign(new dom.window.Event(type, { bubbles: true }), init)) })
/** React's own handlers of the one field drawn. */
const field = () => {
  const input = host.querySelector('input')! as unknown as Record<string, any>
  return { input, props: input[Object.keys(input).find((k) => k.startsWith('__reactProps$'))!] }
}
async function type(value: string): Promise<void> {
  const { input, props } = field()
  await act(async () => { input.value = value; props.onChange({ target: input, currentTarget: input, nativeEvent: {} }) })
}
const key = (name: string) => ({ key: name, preventDefault: () => {}, stopPropagation: () => {}, nativeEvent: {} })

describe('a followed [[link]]', () => {
  /** A place that follows links by `list`, and what it opened. */
  async function place(first: { notes: unknown[]; unfinished?: string }) {
    const { useFollowWikiLink } = await import('../../web/src/components/notes/wiki-link/useFollowWikiLink')
    const opened: unknown[][] = []
    const asked = vi.fn()
    let follow!: (target: string) => void
    const Place = ({ list }: { list: any }) => {
      follow = useFollowWikiLink({ list, navigate: (...a) => opened.push(a), onAmbiguous: () => {}, onUnknown: asked })
      return null
    }
    const show = (list: { notes: unknown[]; unfinished?: string }) => draw(Place, { list: listOf(list) })
    await show(first)
    return { opened, asked, show, click: (target: string) => act(async () => { follow(target) }) }
  }

  it('opens nothing while the list has no titles, and its note once the list has them', async () => {
    const p = await place(FROM_FILES)
    await p.click('Rose garden')
    expect(p.opened).toEqual([])
    expect(p.asked).toHaveBeenCalled()
    await p.show(WHOLE)
    expect(p.opened).toEqual([['plants/rg-1.md']])
    await p.show({ ...WHOLE })
    expect(p.opened, 'followed once').toHaveLength(1)
  })

  it('opens a name no note has to be written, by a whole list only', async () => {
    const p = await place({ notes: [], unfinished: 'indexing' })
    await p.click('A new idea')
    expect(p.opened).toEqual([])
    await p.show(WHOLE)
    expect(p.opened).toEqual([['A new idea.md', { mayCreate: true }]])
  })

  it('is let go by any other press or key before the list came', async () => {
    for (const event of ['pointerdown', 'keydown']) {
      const p = await place(FROM_FILES)
      await p.click('Rose garden')
      await press(event)
      await p.show(WHOLE)
      expect(p.opened, event).toEqual([])
    }
  })

  it('is let go by no key held down, and by no Cmd or Ctrl alone', async () => {
    const p = await place(FROM_FILES)
    await p.click('Rose garden')
    for (const init of [{ key: 'Enter', repeat: true }, { key: 'Meta' }, { key: 'Control' }]) await press('keydown', init)
    await p.show(WHOLE)
    expect(p.opened).toEqual([['plants/rg-1.md']])
    await p.show(FROM_FILES)
    await p.click('Rose garden')
    await press('keydown', { key: 'k', metaKey: true })
    await p.show(WHOLE)
    expect(p.opened, 'a shortcut is another key').toHaveLength(1)
  })

  it('to a title with a / of its own opens that note; a path comes before a title', async () => {
    const p = await place({ notes: [SLASHED, { id: 'n_ip', title: 'Other', path: 'CI/CD.md', name: 'CD' }, { id: 'n_ci', title: 'CI/CD', path: 'work/ci.md', name: 'ci' }] })
    for (const name of ['TCP/IP notes', 'TCP/IP notes#Ports', 'CI/CD', 'work/New one']) await p.click(name)
    expect(p.opened).toEqual([['work/TCP-IP notes.md'], ['work/TCP-IP notes.md'], ['CI/CD.md'], ['work/New one.md', { mayCreate: true }]])
  })

  it('is let go by no press of its own double click', async () => {
    const p = await place(FROM_FILES)
    await p.click('Rose garden')
    for (const detail of [2, 3]) { await press('pointerdown'); await press('mousedown', { detail }) }
    await p.show(WHOLE)
    expect(p.opened).toEqual([['plants/rg-1.md']])
    // A double click somewhere else begins with a first one.
    await p.show(FROM_FILES)
    await p.click('Rose garden')
    for (const detail of [1, 2]) { await press('pointerdown'); await press('mousedown', { detail }) }
    await p.show(WHOLE)
    expect(p.opened, 'moved on').toHaveLength(1)
  })

  it('to a heading opens the note it is in; a name with a # of its own is a name', async () => {
    const p = await place({ notes: [...WHOLE.notes, { id: 'n_c', title: 'C', path: 'C.md', name: 'C' }] })
    await p.click('Rose garden#Watering')
    expect(p.opened).toEqual([['plants/rg-1.md']])
    p.opened.length = 0
    for (const name of ['C# tips', 'C #1', 'C#', 'Nobody#Here']) await p.click(name)
    expect(p.opened).toEqual(['C# tips', 'C #1', 'C#', 'Nobody#Here'].map((name) => [`${name}.md`, { mayCreate: true }]))
  })
})

/** The lists that offer to make a note for the words typed. `chosen`: what each entry made or picked. */
const OFFERS: Record<string, { open: (chosen: unknown[]) => Promise<void>; enter: () => Promise<void> }> = {
  'the [[ list': {
    open: async (chosen) => {
      const { WikiLinkAutocomplete } = await import('../../web/src/components/notes/wiki-link/WikiLinkAutocomplete')
      await draw(WikiLinkAutocomplete, {
        editor: { view: { coordsAtPos: () => ({ left: 0, top: 300, bottom: 310 }) } },
        state: { phase: 'searching', range: { from: 1, to: 2 }, query: 'Rose garden' }, list: listOf(api.list as typeof WHOLE),
        onClose: () => {}, onSelect: (n: { path: string }) => chosen.push(n.path), onCreateNew: (name: string) => chosen.push({ make: name }),
      })
    },
    enter: () => press('keydown', { key: 'Enter' }),
  },
  'the slash menu, Link to note': {
    open: async (chosen) => {
      const { NoteLinkPanel } = await import('../../web/src/components/notes/slash-commands/NoteLinkPanel')
      await draw(NoteLinkPanel, { list: listOf(api.list as typeof WHOLE), onSelect: (name: string) => chosen.push(name === 'rg-1' ? 'plants/rg-1.md' : { make: name }), onBack: () => {} })
      if (!field().input.value) await type('Rose garden')
    },
    enter: async () => {
      const panel = host.querySelector('.notes-task-search') as unknown as Record<string, any>
      const props = panel[Object.keys(panel).find((k) => k.startsWith('__reactProps$'))!]
      await act(async () => { props.onKeyDown(key('Enter')) })
    },
  },
}

describe('a list that offers to make a note', () => {
  for (const [name, offer] of Object.entries(OFFERS)) {
    it(`${name}: no offer while the list has no titles, and it says so`, async () => {
      const chosen: unknown[] = []
      await offer.open(chosen)
      expect(words()).toContain('Indexing notes…')
      expect(words()).not.toContain('Rose garden"')
      await offer.enter()
      expect(chosen).toEqual([])
      api.list = WHOLE
      await offer.open(chosen)
      await offer.enter()
      expect(chosen, 'the note found by its title').toEqual(['plants/rg-1.md'])
    })

    it(`${name}: the offer stands while the server has yet to look for changed files`, async () => {
      const chosen: unknown[] = []
      api.list = SCANNING
      await offer.open(chosen)
      expect(words()).not.toContain('Indexing notes…')
      await offer.enter()
      expect(chosen).toEqual([{ make: 'Rose garden' }])
    })
  }

  it('the command palette: the offer stands then too, and a press or key before the server looked lets it go', async () => {
    api.list = SCANNING
    const { CommandPalette } = await import('../../web/src/components/notes/CommandPalette')
    const { notesListCorpus } = await import('../../web/src/stores/notes-corpus-store')
    const did: string[] = []
    await draw(CommandPalette, { onNavigate: (p: string) => did.push(`open ${p}`), onCreate: (title: string) => did.push(`make ${title}`) })
    await act(async () => { dom.window.dispatchEvent(Object.assign(new dom.window.Event('keydown'), { ctrlKey: true, key: 'k' })) })
    const enter = () => act(async () => { field().props.onKeyDown(key('Enter')) })
    await type('Rose garden')
    await pass(1_000)
    expect(words()).toContain('Create note Rose garden')
    expect(words()).not.toContain('Indexing notes…')
    await enter()
    await pass(100)
    expect(did, 'not before the server looked').toEqual([])
    await press('keydown', { key: 'x' })
    api.list = WHOLE
    await act(async () => { notesListCorpus.renew() })
    await pass(100)
    expect(did, 'let go').toEqual([])
    expect(words(), 'the words are still there').not.toContain('Create note')
    expect(field().input.value).toBe('Rose garden')
  })

  it('the command palette: no offer by a list with no titles, and the list is asked again when the index is whole', async () => {
    const { CommandPalette } = await import('../../web/src/components/notes/CommandPalette')
    const made: string[] = []
    await draw(CommandPalette, { onNavigate: () => {}, onCreate: (title: string) => made.push(title) })
    await act(async () => { dom.window.dispatchEvent(Object.assign(new dom.window.Event('keydown'), { ctrlKey: true, key: 'k' })) })
    await type('A new idea')
    await pass(1_000)
    const enter = () => act(async () => { field().props.onKeyDown(key('Enter')) })
    expect(words()).not.toContain('Create note')
    await enter()
    expect(made).toEqual([])
    api.list = WHOLE
    await act(async () => { for (const cb of api.events.get('notes:index-ready') ?? []) cb() })
    await pass(0)
    expect(words()).toContain('Create note A new idea')
    await enter()
    expect(made).toEqual(['A new idea'])
  })

  it("the command palette: no offer for a note's file name either, only for a name no note has", async () => {
    api.list = { notes: [...WHOLE.notes, SLASHED] }
    const { CommandPalette } = await import('../../web/src/components/notes/CommandPalette')
    await draw(CommandPalette, { onNavigate: () => {}, onCreate: () => {} })
    await act(async () => { dom.window.dispatchEvent(Object.assign(new dom.window.Event('keydown'), { ctrlKey: true, key: 'k' })) })
    for (const [name, offered] of [['rg-1', false], ['rose garden', false], ['TCP/IP notes', false], ['TCP/UDP notes', true], ['Rose garden# tips', true]] as const) {
      await type(name)
      await pass(1_000)
      expect(words().includes('Create note'), name).toBe(offered)
    }
  })
})

describe('whether to offer a new note', () => {
  /** A list that counts how often the notes in it were looked at by title, which no row is drawn by. */
  const counted = () => {
    const seen = { looks: 0 }
    const notes = WHOLE.notes.map(({ title, ...note }) => ({ ...note, get title() { seen.looks += 1; return title } }))
    return { seen, body: { notes }, list: listOf({ notes }) }
  }
  type Counted = ReturnType<typeof counted>
  /** Each list, drawn anew with every prop a new object but the notes: `name` typed, of the notes of `of`. */
  const DRAWS: Record<string, (of: Counted, name: string) => Promise<void>> = {
    'the [[ list': async (of, name) => {
      const { WikiLinkAutocomplete } = await import('../../web/src/components/notes/wiki-link/WikiLinkAutocomplete')
      await draw(WikiLinkAutocomplete, {
        editor: { view: { coordsAtPos: () => ({ left: 0, top: 300, bottom: 310 }) } },
        state: { phase: 'searching', range: { from: 1, to: 2 }, query: name }, list: of.list,
        onClose: () => {}, onSelect: () => {}, onCreateNew: () => {},
      })
    },
    'the slash menu, Link to note': async (of, name) => {
      const { NoteLinkPanel } = await import('../../web/src/components/notes/slash-commands/NoteLinkPanel')
      await draw(NoteLinkPanel, { list: of.list, onSelect: () => {}, onBack: () => {} })
      if (field().input.value !== name) await type(name)
    },
    'the command palette': async (of, name) => {
      const { CommandPalette } = await import('../../web/src/components/notes/CommandPalette')
      const { notesListCorpus } = await import('../../web/src/stores/notes-corpus-store')
      const first = !host.querySelector('input')
      if (api.list !== of.body) { api.list = of.body; if (!first) await act(async () => { notesListCorpus.renew() }) }
      await draw(CommandPalette, { onNavigate: () => {}, onCreate: () => {} })
      if (first) await act(async () => { dom.window.dispatchEvent(Object.assign(new dom.window.Event('keydown'), { ctrlKey: true, key: 'k' })) })
      if (field().input.value !== name) await type(name)
      await pass(1_000)
    },
  }
  for (const [place, drawn] of Object.entries(DRAWS)) {
    it(`${place}: does not go through the list again when it is drawn again`, async () => {
      const one = counted()
      await drawn(one, 'A new idea')
      expect(words()).toMatch(/(Create|Link new).*A new idea/)
      const once = one.seen.looks
      expect(once).toBeGreaterThan(0)
      for (let i = 0; i < 5; i++) await drawn(one, 'A new idea')
      expect(one.seen.looks, 'drawn again').toBe(once)
      await drawn(one, 'Rose garden')
      expect(words()).not.toMatch(/(Create|Link new).*Rose garden/)
      const two = counted()
      await drawn(two, 'Rose garden')
      expect(two.seen.looks, 'another list').toBeGreaterThan(0)
    })
  }
})

/** Each way to make a note for a name, by the function it is in, with how it knows that no note has it. */
const ENTRIES: Record<string, string> = {
  'components/notes/wiki-link/useFollowWikiLink.ts decide: mayCreate': "resolveWikiLinkTarget said 'unresolved', by a list that is as of now",
  'components/notes/wiki-link/WikiLinkAutocomplete.tsx WikiLinkAutocomplete: onCreateNew': 'only an offer (mayOfferNew): the name chosen is followed (useFollowWikiLink)',
  'components/notes/CommandPalette.tsx CommandPalette: onCreate': 'its search answered, and useFollowWikiLink found no note of the name',
  'pages/NotesPage.tsx handleFollowLink: createPathsRef.set': 'told by the followed link (mayCreate)',
  'pages/NotesPage.tsx makeNote: createPathsRef.set': 'handleQuickCreate and handleNewNote, below: open while its create is out',
  'pages/NotesPage.tsx madeNote: createPathsRef.set': 'the same note, once that create is answered',
  'pages/NotesPage.tsx write: createPathsRef.set': 'the same note at the next free name, for its first name was taken meanwhile',
  'pages/NotesPage.tsx handleQuickCreate: createNote': 'the palette asked; create-only, so a file with the name is never replaced',
  'pages/NotesPage.tsx write: createNote': 'a new Untitled note: a free name, not one that was looked for',
  'popout/PopoutNote.tsx handleFollowLink: create': 'told by the followed link (mayCreate)',
  'pages/NotesPage.tsx NotesPage: mayCreate': 'reads createPathsRef, which the entries above fill',
  'popout/PopoutNote.tsx PopoutNote: mayCreate': "reads the window's own create=1, which a followed link gives",
  'hooks/useNoteContent.ts useNoteContent: saveNoteContent': 'saves the open note; with no hash only a note that mayCreate said yes to, or one read as empty',
  'components/notes/vault-raw-io.ts (module): saveNoteContent': 'saves the open note, by the hash of its own read',
  'components/notes/departed-note-save.ts bring: saveNoteContent': 'saves words left behind in a note that was open, by the hash of its read',
  'components/notes/recover-unsaved.ts hand: createNote': 'words of a note whose first save never landed, left by a page that is gone; create-only',
  'hooks/useNoteGone.ts createOnce: createNote': 'the read of that very file said it is not there, or text is kept beside it; create-only',
}

const WEB_SRC = path.resolve(__dirname, '../../web/src')
const OFFER_PROPS = new Set(['onCreateNew'])

/** Every place in `source` that makes a note, or lets one be made, by the named function around it. */
function makes(rel: string, source: string): string[] {
  const file = ts.createSourceFile(rel, source, ts.ScriptTarget.Latest, true, rel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const found = new Set<string>()
  const renamed = new Map(file.statements.filter(ts.isImportDeclaration).flatMap((s) => {
    const names = s.importClause?.namedBindings
    return names && ts.isNamedImports(names) ? names.elements.filter((e) => e.propertyName).map((e) => [e.name.text, e.propertyName!.text] as [string, string]) : []
  }))
  const around = (n: ts.Node): string => {
    for (let at = n.parent; at; at = at.parent) {
      if (ts.isFunctionDeclaration(at) && at.name) return at.name.text
      if (ts.isVariableDeclaration(at) && at.initializer && /=>|function/.test(at.initializer.getText()) && ts.isIdentifier(at.name) && at.name.text !== 'made') return at.name.text
    }
    return '(module)'
  }
  const outermost = (n: ts.Node): string => {
    let name = '(module)'
    for (let at = n.parent; at; at = at.parent) if (ts.isFunctionDeclaration(at) && at.name) name = at.name.text
    return name
  }
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const callee = n.expression.getText()
      const maker = ts.isPropertyAccessExpression(n.expression) ? n.expression.name.text : renamed.get(callee) ?? callee
      if (maker === 'createNote') found.add(`${rel} ${around(n)}: createNote`)
      if (maker === 'saveNoteContent') found.add(`${rel} ${outermost(n)}: saveNoteContent`)
      if (/createPathsRef\.current\.set$/.test(callee)) found.add(`${rel} ${around(n)}: createPathsRef.set`)
      if (OFFER_PROPS.has(callee)) found.add(`${rel} ${outermost(n)}: ${callee}`)
      if (callee === 'onCreate' && rel.startsWith('components/notes/')) found.add(`${rel} ${outermost(n)}: onCreate`)
      if (/^api(Post|Put)/.test(callee) && /^['"`]\/api\/(v1\/notes|notes-v2\/content\/)['"`$]/.test(n.arguments[0]?.getText() ?? '') && rel !== 'api/notes-v2.ts') found.add(`${rel} ${around(n)}: ${callee}`)
      if (callee === 'openPopout' && n.arguments[0]?.getText() === "'note'" && /\bcreate\s*:/.test(n.arguments[1]?.getText() ?? '')) found.add(`${rel} ${around(n)}: create`)
    }
    if ((ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) && n.name.getText() === 'mayCreate') found.add(`${rel} ${around(n)}: mayCreate`)
    ts.forEachChild(n, visit)
  }
  visit(file)
  return [...found]
}

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : sources(full)
    return /\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts') ? [full] : []
  })
}

describe('every way to make a note for a name', () => {
  it('stands in the list above, with how it knows that no note has the name', () => {
    const all = sources(WEB_SRC).flatMap((f) => makes(path.relative(WEB_SRC, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')))
    expect(all.sort(), 'a new way to make a note: go by resolveWikiLinkTarget (never by "the list does not have it"), then add it to ENTRIES').toEqual(Object.keys(ENTRIES).sort())
  })

  it('is seen under each spelling the scan knows', () => {
    const at = (source: string) => makes('popout/New.tsx', source)
    expect(at("const open = (p: string) => { openPopout('note', { path: p, create: 1 }) }")).toEqual(['popout/New.tsx open: create'])
    expect(at("const go = () => { void createNote('x.md') }")).toEqual(['popout/New.tsx go: createNote'])
    expect(at("import { createNote as make } from '@/api/notes-v2'\nconst go = () => { void make('x.md') }")).toEqual(['popout/New.tsx go: createNote'])
    expect(at("const go = () => { void api.createNote('x.md') }")).toEqual(['popout/New.tsx go: createNote'])
    expect(at("function Go() { void saveNoteContent('x.md', '') }")).toEqual(['popout/New.tsx Go: saveNoteContent'])
    for (const given of ['mayCreate', 'mayCreate: !found']) expect(at(`const go = (mayCreate: true) => { navigate('x.md', { ${given} }) }`)).toEqual(['popout/New.tsx go: mayCreate'])
  })

  it('no place looks a name up in the notes list by itself: only resolveWikiLinkTarget knows whether the list is whole', () => {
    // A note's title or name compared with the words asked for, in a file that holds the list.
    const LOOKUP = /\.(some|find|every|findIndex)\(\s*\(?\w+\)?\s*=>[^;\n]*\.(title|name)\b[^;\n]*[!=]==/
    expect('const exactTitleExists = notes.some((n) => (n.title || n.name).toLowerCase() === lower);', 'the palette had one').toMatch(LOOKUP)
    const holds = sources(WEB_SRC).filter((f) => /\b(NotesList|NoteListItem|useNotesListCorpus|fetchNotesList)\b/.test(fs.readFileSync(f, 'utf8')))
    expect(holds.length).toBeGreaterThan(5)
    expect(holds.filter((f) => LOOKUP.test(fs.readFileSync(f, 'utf8'))).map((f) => path.basename(f))).toEqual([])
  })
})
