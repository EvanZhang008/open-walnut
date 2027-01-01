/**
 * What the Notes page sends for a locked note by itself (web/src/components/notes/locked-note-saves.ts,
 * useLockedNoteEditor.ts), with the real API client and a server that keeps versions as the store does:
 *  - none of it is a use of Passwords: each such request says `x-walnut-vault-quiet: 1`, so a save
 *    that keeps failing never holds the idle lock off. Show, and the saves of what is typed, do count;
 *  - however often it is sent, and whichever answer is lost, the note holds the words once;
 *  - one that lands under the open editor is never taken for another window's change;
 *  - a note renamed in another window, of which no page is told the new name, is found by its id.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

type Ed = { md: string; isDestroyed: boolean; on: (name: string, fn: () => void) => void; destroy: () => void }
const events = vi.hoisted(() => new Map<string, (data: unknown) => void>())
vi.mock('@/hooks/useWebSocket', () => ({ useEvent: (name: string, fn: (data: unknown) => void) => { events.set(name, fn) } }))
vi.mock('@/api/vault-live', () => ({}))
vi.mock('@/api/notes-v2', () => ({ fetchNotesList: async () => server.list() }))
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))
vi.mock('@/components/passwords/with-passwords-unlock', () => ({ withPasswordsUnlock: (_sub: string, call: () => unknown) => call() }))
vi.mock('@/components/passwords/unlock-sheet-busy', () => ({ SHEET_BUSY_WORDS: '', unlockSheetBusy: () => false }))
vi.mock('@/components/notes/editor-keep-source', () => ({ markdownKeepingSource: (ed: { md: string }) => ed.md }))
vi.mock('@/components/notes/editor-merge', async () => {
  const { threeWayMerge } = await import('@open-walnut/three-way-merge')
  return {
    showInEditor: (ed: { md: string }, body: string) => { ed.md = body },
    mergeIntoEditor: (ed: { md: string }, base: string, ours: string, theirs: string) => {
      const m = threeWayMerge(base, ours, theirs)
      if (m.ok) ed.md = m.merged
      return m.ok ? { ok: true, merged: m.merged, frontmatter: '', body: m.merged } : { ok: false }
    },
  }
})

/** The server: a save lands on the version it names only. `fails` answer the next saves, in order; the last one stays. */
const server = {
  files: new Map<string, string>(),
  fails: [] as Array<'ok' | 'away' | '500' | 'answer lost'>,
  calls: [] as string[],
  held: null as Promise<void> | null,
  /** One gate for each of the next saves: it gets to the file only once its gate opens. */
  gates: [] as Array<Promise<void>>,
  /** The list is made from files it read before the last rename. */
  listBehind: null as Array<{ id?: string; path: string; name: string }> | null,
  list: () => ({ notes: server.listBehind ?? listOf(server.files), unfinished: null }),
}
const listOf = (files: Map<string, string>) => [...files].map(([path, text]) => ({ path, name: path, ...(/^id: (\S+)$/m.test(text) ? { id: /^id: (\S+)$/m.exec(text)![1] } : {}) }))
const gate = () => { let open = () => {}; server.gates.push(new Promise((r) => { open = r })); return () => open() }
const hashOf = (s: string) => `h${s.length}:${[...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7)}`
const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body }) as Response

async function fetchStub(url: string, init: { body: string; headers: Record<string, string> }): Promise<Response> {
  const op = url.replace('/api/v1/vault/notes/', '')
  const { path, content, expectedHash } = JSON.parse(init.body) as { path: string; content?: string; expectedHash?: string }
  server.calls.push(`${op}${init.headers['x-walnut-vault-quiet'] === '1' ? ' quiet' : ''}`)
  const how = op !== 'save' ? 'ok' : server.fails.length > 1 ? server.fails.shift()! : server.fails[0] ?? 'ok'
  if (how === 'away') throw new TypeError('Failed to fetch')
  if (how === '500') return reply(500, { error: 'Disk full' })
  if (op === 'save') await server.gates.shift()
  const now = server.files.get(path)
  await server.held
  if (now === undefined) return reply(404, { error: 'No such note', code: 'not_found' })
  if (op === 'read') return reply(200, { content: now, contentHash: hashOf(now), updatedAt: 'now', path })
  if (expectedHash !== hashOf(now)) return reply(409, { error: 'The note changed', code: 'conflict' })
  server.files.set(path, content!)
  if (how === 'answer lost') throw new TypeError('Failed to fetch')
  return reply(200, { contentHash: hashOf(content!), updatedAt: 'now', path })
}

const store = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) } })
vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
const { window, document } = parseHTML('<html><body></body></html>')
vi.stubGlobal('window', window)
vi.stubGlobal('document', document)
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
vi.stubGlobal('fetch', fetchStub)

const saves = await import('../../web/src/components/notes/locked-note-saves')
const { useLockedNoteEditor } = await import('../../web/src/components/notes/useLockedNoteEditor')

const LINES = ['Monday: one.', 'Tuesday: two.', 'Wednesday: three.', 'Thursday: four.']
const textOf = (lines: string[]) => `${lines.join('\n')}\n`
const BASE = textOf(LINES)
const edit = (text: string) => ({ text, base: BASE, hash: hashOf(BASE) })
const after = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const copies = (path = 'n.md') => server.files.get(path)!.split('MINE.').length - 1

beforeEach(() => {
  vi.useFakeTimers()
  saves.resetLockedNoteSavesForTest()
  store.set('walnut.vault.session', 'tok')
  server.files = new Map([['n.md', BASE]])
  server.fails = []
  server.calls = []
  server.held = null
  server.gates = []
  server.listBehind = null
})
afterEach(() => { vi.useRealTimers() })

describe('a kept edit the page sends again by itself', () => {
  const places = LINES.flatMap((_, mine) => LINES.map((_line, theirs) => ({ mine: mine + 1, theirs: theirs + 1 })))
  it.each(places)('is in the note once when the merged save landed and its answer was lost (a new line after line $mine, theirs changed line $theirs)', async ({ mine, theirs }) => {
    const other = LINES.map((l, i) => (i === theirs - 1 ? `${l} Theirs.` : l))
    server.files.set('n.md', textOf(other)) // another window saved first
    server.fails = ['ok', 'answer lost', 'ok']
    saves.keepUnsavedEdit('n.md', edit(textOf([...LINES.slice(0, mine), 'MINE.', ...LINES.slice(mine)])))
    await after(120_000)
    const waits = saves.takeUnsavedEdit('n.md')
    expect(server.files.get('n.md')).toContain('Theirs.')
    expect(copies()).toBe(waits ? 0 : 1) // two changes that cannot merge wait for Show
  })

  it('is no use of Passwords: only the first send of typed words counts, and no send after it', async () => {
    server.fails = ['500']
    saves.keepUnsavedEdit('n.md', edit(`${BASE}MINE.\n`), { typed: true })
    await after(10 * 60_000)
    expect(server.calls.length).toBeGreaterThan(20)
    expect(server.calls.slice(0, 1)).toEqual(['save'])
    expect(new Set(server.calls.slice(1))).toEqual(new Set(['save quiet']))
  })

  it('is no use of Passwords after a newer save either: the read and the merged save are quiet', async () => {
    server.files.set('n.md', BASE.replace('one.', 'one. Theirs.'))
    saves.keepUnsavedEdit('n.md', edit(`${BASE}MINE.\n`), { typed: true })
    await after(0)
    expect(server.calls).toEqual(['save', 'read quiet', 'save quiet'])
    expect(copies()).toBe(1)
  })

  it('is no use of Passwords when words kept from elsewhere, an unlock, a rename or a failed panel save sends it', async () => {
    saves.keepUnsavedEdit('n.md', edit(`${BASE}MINE.\n`))
    await after(0)
    expect(server.calls.splice(0)).toEqual(['save quiet'])

    store.delete('walnut.vault.session')
    saves.keepUnsavedEdit('n.md', { text: `${BASE}MINE. More.\n`, base: BASE, hash: 'old' }, { typed: true })
    await after(60_000)
    expect(server.calls).toEqual([])
    store.set('walnut.vault.session', 'tok2')
    saves.flushUnsavedEdits()
    await after(0)
    expect(new Set(server.calls.splice(0))).toEqual(new Set(['save quiet', 'read quiet']))

    const owner = Symbol('panel')
    server.files.set('n.md', BASE)
    const gone = saves.holdSending('n.md', edit(`${BASE}MINE.\n`), owner)
    saves.releaseSending(owner)
    saves.settleSending(gone, false)
    await after(0)
    expect(server.calls.splice(0)).toEqual(['save quiet'])
  })

  it('goes again at the new path when a rename is known here only after the old path refused it', async () => {
    server.files = new Map([['new.md', BASE]])
    saves.keepUnsavedEdit('n.md', edit(`${BASE}MINE.\n`))
    await after(60_000)
    expect(server.calls.splice(0)).toEqual(['save quiet']) // refused: not sent again there
    saves.moveUnsavedEdits('n.md', 'new.md')
    await after(0)
    expect(server.calls).toEqual(['save quiet'])
    expect(copies('new.md')).toBe(1)
  })

  it('sends nothing more once Show took it, also when its save was out', async () => {
    server.files.set('n.md', BASE.replace('one.', 'one. Theirs.'))
    let answer = () => {}
    server.held = new Promise((r) => { answer = r })
    saves.keepUnsavedEdit('n.md', edit(`${BASE}MINE.\n`))
    await after(0)
    expect(saves.takeUnsavedEdit('n.md')).toEqual(edit(`${BASE}MINE.\n`))
    answer()
    await after(60_000)
    expect(server.calls.filter((c) => c.startsWith('save'))).toHaveLength(1)
    expect(copies()).toBe(0)
  })
})

describe('a note renamed in another window', () => {
  const ID = '---\nid: n_one\n---\n'
  const NOTE = ID + BASE
  const mine = { text: `${NOTE}MINE.\n`, base: NOTE, hash: hashOf(NOTE) }
  const rename = (from: string, to: string) => { server.files.set(to, server.files.get(from)!); server.files.delete(from) }
  beforeEach(() => { server.files.set('n.md', NOTE) })

  it('gets its kept edit under the new name, with no one coming back to it', async () => {
    server.fails = ['away', 'ok']
    saves.keepUnsavedEdit('n.md', mine)
    await after(0)
    rename('n.md', 'dir/new.md')
    await after(60_000)
    expect(server.files.get('dir/new.md')).toBe(mine.text)
    expect(server.files.has('n.md')).toBe(false)
    expect(new Set(server.calls)).toEqual(new Set(['save quiet']))
    expect(saves.takeUnsavedEdit('n.md') ?? saves.takeUnsavedEdit('dir/new.md')).toBeNull()
  })

  it('gets it when the list of notes learns of the new name a moment later', async () => {
    server.listBehind = listOf(server.files)
    rename('n.md', 'new.md')
    saves.keepUnsavedEdit('n.md', mine)
    await after(500)
    expect(server.files.get('new.md')).toBe(NOTE)
    server.listBehind = null
    await after(60_000)
    expect(server.files.get('new.md')).toBe(mine.text)
  })

  it('gets it, and the note made at the old name since gets none of it', async () => {
    rename('n.md', 'new.md')
    const another = `---\nid: n_two\n---\n${BASE}`
    server.files.set('n.md', another)
    saves.keepUnsavedEdit('n.md', mine)
    await after(60_000)
    expect(server.files.get('n.md')).toBe(another)
    expect(server.files.get('new.md')).toBe(mine.text)
  })

  it('copied there too: no copy gets the edit by guess, it waits for Show', async () => {
    server.files.set('copy.md', NOTE)
    rename('n.md', 'new.md')
    saves.keepUnsavedEdit('n.md', mine)
    await after(60_000)
    expect([server.files.get('copy.md'), server.files.get('new.md')]).toEqual([NOTE, NOTE])
    await saves.bringRenamedEdit('new.md', NOTE)
    expect(saves.takeUnsavedEdit('new.md')).toEqual(mine)
  })

  it('deleted instead: nothing is written and nothing more is sent', async () => {
    server.files.delete('n.md')
    saves.keepUnsavedEdit('n.md', mine)
    await after(10 * 60_000)
    expect(server.calls).toEqual(['save quiet'])
    expect(server.files.size).toBe(0)
    expect(saves.takeUnsavedEdit('n.md')).toEqual(mine)
  })

  it('shows, under its new name, an edit that waits for the next Show; a copy of the note with the same id does not take it', async () => {
    server.files.set('n.md', NOTE.replace('one.', 'theirs.'))
    const clash = { ...mine, text: NOTE.replace('one.', 'MINE.') }
    saves.keepUnsavedEdit('n.md', clash)
    await after(0)
    server.files.set('copy.md', server.files.get('n.md')!)
    await saves.bringRenamedEdit('copy.md', server.files.get('copy.md')!)
    expect(saves.takeUnsavedEdit('copy.md')).toBeNull()
    rename('n.md', 'new.md')
    await saves.bringRenamedEdit('new.md', server.files.get('new.md')!)
    expect(saves.takeUnsavedEdit('new.md')).toMatchObject({ text: clash.text, base: NOTE })
  })
})

describe('the open panel', () => {
  async function open() {
    let note!: ReturnType<typeof useLockedNoteEditor>
    const Panel = () => { note = useLockedNoteEditor('n.md'); return null }
    const root = createRoot(document.createElement('div') as never)
    await act(async () => { root.render(createElement(Panel)) })
    await act(async () => { await note.show() })
    let gone = () => {}
    const ed: Ed = { md: note.editorDoc!.body, isDestroyed: false, on: (_name, fn) => { gone = fn }, destroy: () => { gone(); ed.isDestroyed = true } }
    const type = (words: string) => { ed.md += words; note.onEditorUpdate(ed as never) }
    /** Typed at the end of a line, as the person goes on with what is there. */
    const typeAfter = (words: string, more: string) => { ed.md = ed.md.replace(words, words + more); note.onEditorUpdate(ed as never) }
    return { ed, type, typeAfter, note: () => note, leave: () => act(async () => { ed.destroy(); root.unmount() }) }
  }
  const changed = () => events.get('notes:updated')!({ source: 'notes/n', contentHash: 'other' })
  const advance = (ms: number) => act(() => after(ms))
  /** All of it is in the note, once and with no one asked to choose. */
  const allIn = (panel: Awaited<ReturnType<typeof open>>, line: string) => {
    expect(panel.note().conflict).toBeNull()
    expect(server.files.get('n.md')!.split(line)).toHaveLength(2)
    expect(copies()).toBe(1)
  }

  it.each(['answered', 'never answered'])('goes on from a resend that lands under it, its own save then %s: words typed on the same line are saved, and no other window is named', async (how) => {
    server.fails = ['away', 'ok', ...(how === 'answered' ? [] : ['away' as const]), 'ok']
    saves.keepUnsavedEdit('n.md', edit(BASE.replace('one.', 'one. MINE.')))
    await after(0)
    const resend = gate()
    const own = gate()
    await after(600) // the resend is out
    const panel = await open()
    panel.typeAfter('MINE.', ' More.')
    resend()
    await advance(0)
    expect(server.files.get('n.md')).toContain('Monday: one. MINE.\n')
    own()
    await advance(20_000)
    if (how !== 'answered') { panel.typeAfter('More.', ' Last.'); await advance(20_000) }
    allIn(panel, how === 'answered' ? 'Monday: one. MINE. More.\n' : 'Monday: one. MINE. More. Last.\n')
  })

  it('goes on from its own save whose answer was lost', async () => {
    const panel = await open()
    server.fails = ['answer lost', 'ok']
    panel.typeAfter('one.', ' MINE.')
    await advance(700)
    panel.typeAfter('MINE.', ' More.')
    await advance(20_000)
    allIn(panel, 'Monday: one. MINE. More.\n')
  })

  it('left while its save was out, and more was typed on that line: all of it is saved with no one coming back', async () => {
    const panel = await open()
    const out = gate()
    const kept = gate()
    server.fails = ['answer lost', 'ok']
    panel.typeAfter('one.', ' MINE.')
    await advance(700)
    panel.typeAfter('MINE.', ' More.')
    await panel.leave()
    out()
    await after(0)
    expect(server.files.get('n.md')).toContain('Monday: one. MINE.\n')
    kept()
    await after(60_000)
    expect(server.files.get('n.md')).toContain('Monday: one. MINE. More.\n')
    expect(saves.takeUnsavedEdit('n.md')).toBeNull()
  })

  it('still asks when another window changed the same line', async () => {
    const panel = await open()
    server.files.set('n.md', BASE.replace('one.', 'one. Theirs.'))
    panel.typeAfter('one.', ' MINE.')
    await advance(20_000)
    expect(panel.note().conflict).not.toBeNull()
    expect(copies()).toBe(0)
  })

  it('counts Show and what is typed as a use of Passwords, and nothing it sends by itself', async () => {
    const panel = await open()
    expect(server.calls.splice(0)).toEqual(['read'])

    // Typed: its save counts. Another window saved first: the read that follows is the page's own.
    panel.type('MINE.\n')
    await act(() => after(700))
    expect(server.calls.splice(0)).toEqual(['save'])
    server.files.set('n.md', server.files.get('n.md')!.replace('one.', 'one. Theirs.'))
    panel.type('More.\n')
    await act(() => after(700))
    expect(server.calls.splice(0)).toEqual(['save', 'read quiet', 'save'])

    // Another window saves while this one only shows the note.
    server.files.set('n.md', server.files.get('n.md')!.replace('two.', 'two. Theirs.'))
    await act(async () => { changed(); await after(0) })
    expect(server.calls.splice(0)).toEqual(['read quiet'])
    expect(panel.ed.md).toContain('two. Theirs.')

    // Typed and left, and the save keeps failing: the first send counts, and no other.
    server.fails = ['500']
    panel.type('Last.\n')
    await panel.leave()
    await after(5 * 60_000)
    expect(server.calls.length).toBeGreaterThan(10)
    expect(server.calls.filter((c) => c !== 'save quiet')).toEqual(['save'])
  })
})
