/**
 * Every read of the entity-label store on the render path is some reader's.
 *
 * A component is told of a name's change when it read that name inside its own reader's scope,
 * `labels.read(() => ...)` (hooks/useEntityLabels.ts useLabelReader). A read outside any scope is
 * noted for nobody: whoever made it shows the old name until something else draws it. Until
 * 2026-12-21 a read was noted for whichever reader had started last, so the order of the lines
 * in a component decided who was told, and a component with no hook at all gave its names to
 * some other row; a scan of lines for a fixed list of names held today's code and not the rule
 * (review of the label readers, round 1: P3, T1, T2, T3).
 *
 * Held here, from the sources (helpers/label-read-scan.ts, the TypeScript parser):
 *  - A component, a hook or a file's own code that reads the store outside a scope is on HELD,
 *    with what it reads there (each read by its name), why those need no reader, and what draws
 *    them again. A new one fails; so does one more read in a listed unit, another read in place
 *    of one, and a listed one that is gone.
 *  - A helper on HELD passes nothing on to who calls it, so who names it is listed with it: one
 *    more caller, which may be a render, fails.
 *  - What counts as a read is found, not listed: from the store's own `note` through every helper
 *    that names a reading helper, under whatever name it was imported.
 *  - A hook that keeps a value made through a reader (a memo, an effect, a callback, a state's
 *    first value) knows when the reader is another: the reader is another object after a name it
 *    read changed.
 * What it does not see is listed in the scan's own header.
 *
 * A land takes it for every change under web/src and for a change to the scan's own files:
 * scripts/test-layers.mjs takes a test for a scan of the tree by its name (hence "guard": this
 * file's reading is in its helper, so its own text would not say so), and for the reach of one by
 * the paths its own text names (TREE and SCAN_FILES below). It is recorded over the land's limit
 * for a quick guard, and a land should not go on without it: a slow guard gives no verdict when
 * the land's hold ends before it. So it is on the list of scans the land layer takes whatever they
 * are recorded at (scripts/test-layers.mjs LAND_LISTED_SCANS), runs with the quick guards of
 * every such change, and `bun run test:land` runs it. `bun run test`, test:changed and
 * test:pre-commit do not for a change under web/src: `bun run test:focus` with this file's path
 * does.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WEB_SRC, scanLabelReads } from './helpers/label-read-scan'

/** The tree the scan reads (the helper's WEB_SRC), from the repo root. */
const TREE = 'web/src'
/** The scan's own files: a change to either can change what it reports, so a land runs this guard for one too. */
const SCAN_FILES = ['tests/web/helpers/label-read-scan.ts', 'tests/web/agent-guard-ast.ts']
/** The repo's root, from this file. */
const REPO = path.resolve(import.meta.dirname, '../..')
/** The files a file of the repo imports by a relative path, from the repo root (its import lines; a `.ts` beside it). */
function relativeImports(file: string): string[] {
  const text = fs.readFileSync(path.join(REPO, file), 'utf8')
  return [...text.matchAll(/^import\b[^'"\n]*\bfrom\s+['"](\.{1,2}\/[^'"]+)['"]/gm)]
    .map((m) => `${path.relative(REPO, path.resolve(REPO, path.dirname(file), m[1])).split(path.sep).join('/')}.ts`)
}

/** What a unit reads outside a scope (each read by its name, sorted), why it needs no reader, and what draws its words again. `namedBy`: for a held helper, the units that name it. */
interface Held { reads: string[]; why: string; drawnAgainBy: string; namedBy?: string[] }

const NOTE_EDITOR = {
  why: 'a note\'s text becomes the editor\'s document when it is loaded, pasted or merged from the disk, and is compared with it at a save: tags become links named once',
  drawnAgainBy: 'nothing, on purpose: the document is the user\'s working copy and is not rewritten for a name; the next load of the note reads the names again',
}

/**
 * The units that read the store outside any reader's scope, as they stood on 2026-12-21. None of
 * them shows a name that nobody tells it of: the two that did (a compaction row's first line, a
 * popped-out chat's window title) have a reader now and left this list
 * (tests/web/entity-label-surfaces.test.ts, tests/web/popout-session-title.test.ts). A new entry
 * says the same of itself in `drawnAgainBy`, or is given a reader.
 */
const HELD: Record<string, Held> = {
  'components/board/TaskBoardPane.tsx: TaskBoardPane': {
    reads: ['renderMarkdownWithRefs', 'renderMarkdownWithRefs'],
    why: 'a message as it is sent from the dock (a click): rendered once so the frame can show it at once',
    drawnAgainBy: 'the pane\'s own reader: the stored message is rendered in `renderedText` through labels.read, and every data post hands the frame that table whole',
  },
  'components/chat/ChatInput.tsx: ChatInputBody': {
    reads: ['inlineRefs', 'inlineRefs', 'readDraftSplit'],
    why: 'a tag becomes the box\'s own token when text enters the box (a draft restored, a prefill, a paste): the token\'s words are the user\'s text from then on',
    drawnAgainBy: 'nothing to draw: the box holds text',
  },
  'components/chat/useComposerPills.ts: useComposerPills': {
    reads: ['composerSegments'],
    why: 'the pills over the composer\'s text: a pill shows the token\'s own words, which are text in the box; a source\'s name is read only to draw the part of those words that is the name quieter',
    drawnAgainBy: 'nothing to draw: the words do not change with the name. Which part is drawn quieter is worked out again at the composer\'s next change of text or references',
  },
  'components/common/FileMarkdownEditor.tsx: FileMarkdownEditor': { reads: ['markdownKeepingSource', 'replaceDocument', 'untouchedMarkdown'], ...NOTE_EDITOR },
  'components/notes/MarkdownEditorPanel.tsx: MarkdownEditorPanel': { reads: ['markdownKeepingSource', 'markdownKeepingSource', 'readable'], ...NOTE_EDITOR },
  'components/notes/NotesEditor.tsx: NotesEditor': { reads: ['entityRefsToMarkdownLinks', 'entityRefsToMarkdownLinks', 'entityRefsToMarkdownLinks', 'loadsAs', 'replaceDocument'], ...NOTE_EDITOR },
  'components/notes/useLockedNoteEditor.ts: useLockedNoteEditor': { reads: ['markdownKeepingSource', 'markdownKeepingSource', 'mergeIntoEditor', 'showInEditor'], ...NOTE_EDITOR },
  'hooks/useFieldContent.ts: useFieldContent': { reads: ['markdownKeepingSource', 'showInEditor'], ...NOTE_EDITOR },
  'hooks/useGlobalNotes.ts: useGlobalNotes': { reads: ['markdownKeepingSource', 'showInEditor'], ...NOTE_EDITOR },
  'hooks/useNoteContent.ts: useNoteContent': { reads: ['leavingMarkdown', 'leavingMarkdown', 'leavingMarkdown', 'markdownKeepingSource', 'readAhead', 'showInEditor', 'untouchedMarkdown'], ...NOTE_EDITOR },
  'components/org/useBriefFileOpener.tsx: useBriefFileOpener': {
    reads: ['renderBlock'],
    why: 'a click on a path in the Brief: the letter is rendered again to find the block that holds the path',
    drawnAgainBy: 'nothing to draw: the render is read for its paths and thrown away',
  },
  'contexts/notifications/NotificationProvider.tsx: NotificationProvider': {
    reads: ['stripEntityRefsToText'],
    why: 'a scheduled job\'s notification, made once as its event comes: a toast and a feed line are plain text',
    drawnAgainBy: 'nothing to draw: the feed keeps the words',
  },
  'pages/MainPage.tsx: MainPage': {
    reads: ['stripEntityRefsToText'],
    why: 'Save as task (a click): the new task\'s title is the draft\'s first line as it reads then',
    drawnAgainBy: 'nothing to draw: the title is sent to the server',
  },
  'utils/markdown.ts: <module>': {
    reads: ['idAnchor', 'idHref', 'taskRefAnchor'],
    why: 'the renderers the file gives the shared parser as it loads: they run inside marked.parse, which the scan takes for a read wherever it is called',
    drawnAgainBy: 'the reader around the render that ran the parser',
  },
  'utils/markdown.ts: markdownToRichHtml': {
    reads: ['marked.parse'],
    why: 'a copy made at a click: the words go to the clipboard as they read then',
    drawnAgainBy: 'nothing to draw',
    // Each calls it from a menu item's or a button's click, never as it draws.
    namedBy: ['components/chat/ChatMessage.tsx: ChatMessageBubble', 'components/common/CopyMessageButtons.tsx: writeRich', 'components/sessions/SessionMessage.tsx: SessionMessageBubble'],
  },
  'components/sessions/ChatThreadRefs.tsx: useChatThreadRefs': {
    reads: ['clickedThreadLink'],
    why: 'a chat row\'s click handler: the links\' switch is read at the click',
    drawnAgainBy: 'nothing to draw',
  },
  'components/org/thread-link-in-list.ts: useThreadLinkInList': {
    reads: ['clickedThreadLink'],
    why: 'a Threads list\'s click handler: the links\' switch is read at the click',
    drawnAgainBy: 'nothing to draw',
  },
  'utils/open-anywhere.ts: useAgentLinkClickFallback': {
    reads: ['linkSelector', 'openAgentLink'],
    why: 'the document\'s one click handler: the links\' switch and the link are read at the click',
    drawnAgainBy: 'nothing to draw',
  },
}

/** The helpers on HELD: a lower case name that is no hook. Each has its `namedBy`. */
const heldHelpers = new Set(Object.keys(HELD).filter((unit) => /: [a-z]/.test(unit) && !/: use[A-Z]/.test(unit)))
const scan = scanLabelReads(heldHelpers)

/** A page of sources for the scan to read: the store, the hook, two helpers, and what a case adds. `held`: the helpers of the page the case holds. */
const page = (more: Record<string, string>, held: string[] = []) => scanLabelReads(new Set(held), {
  'stores/entity-label-store.ts': 'function note(key: string) { void key }\nexport function lookupTaskLabel(id: string) { note(id); return { title: id } }\n',
  'hooks/useEntityLabels.ts': 'export interface LabelReader { read<T>(fn: () => T): T }\nexport function useLabelReader(): LabelReader { return { read: (fn) => fn() } }\n',
  'utils/names.ts': 'import { lookupTaskLabel } from \'@/stores/entity-label-store\';\nexport function titleOf(id: string) { return lookupTaskLabel(id).title }\nexport const shout = (id: string) => titleOf(id).toUpperCase()\n',
  ...more,
})
/** The page's one component file, by its lines. */
const owner = (...lines: string[]) => ({ 'components/Owner.tsx': `${lines.join('\n')}\n` })

describe('every read of the entity-label store on the render path is some reader\'s', () => {
  it('the tree and the files a land reaches this guard by are the ones the scan reads and is made of', () => {
    // A land runs this guard for a change under TREE or to one of SCAN_FILES, which are written
    // here by hand: held to the tree the helper reads, and to every file this one is made of.
    expect(path.relative(REPO, WEB_SRC).split(path.sep).join('/')).toBe(TREE)
    const self = path.relative(REPO, fileURLToPath(import.meta.url)).split(path.sep).join('/')
    const own = relativeImports(self)
    expect(own.length, 'the scan this file imports').toBeGreaterThan(0)
    for (const file of [self, ...SCAN_FILES]) {
      for (const imported of relativeImports(file)) expect(SCAN_FILES, `${file} imports ${imported}: name it in SCAN_FILES, so a change to it runs this guard`).toContain(imported)
    }
  })

  it('a unit that reads outside labels.read(...) is listed, with what it reads, why and what draws it again', () => {
    console.log(`ENTITY-LABEL-READ-SCOPE ${TREE}, scanned by ${SCAN_FILES.join(' and ')}: ${scan.reads.length} units read the store and pass the read on; ${Object.keys(scan.unscoped).length} units read outside a scope (${scan.sites.length} reads)`)
    expect(scan.unscoped, `a read of the label store under ${TREE} outside labels.read(() => ...) is noted for nobody, so its component is never told: read it through the component's own reader (const labels = useLabelReader()), or say in HELD why it needs none and what draws it again. The reads:\n${scan.sites.join('\n')}`).toEqual(Object.fromEntries(Object.entries(HELD).map(([unit, held]) => [unit, held.reads])))
    for (const [unit, held] of Object.entries(HELD)) {
      expect(held.why.length, unit).toBeGreaterThan(20)
      expect(held.drawnAgainBy.length, unit).toBeGreaterThan(10)
    }
  })

  it('a helper that is held passes nothing on, so who names it is listed with it', () => {
    // One more naming of it, in a new unit or in one listed, may be a call as the unit draws: a read outside every scope that the list above would not show.
    expect(scan.heldBy, 'a held helper is named in one more place: read it through a reader there, or add the caller to its namedBy (once for each time it names it) and say why it is no render').toEqual(Object.fromEntries(Object.entries(HELD).filter(([, held]) => held.namedBy).map(([unit, held]) => [unit, held.namedBy])))
    expect([...heldHelpers].sort()).toEqual(Object.keys(scan.heldBy).sort())
  })

  it('what counts as a read is found from the store outward: the helpers that render, and those that only pass a render on', () => {
    // The scan reads something: the store's lookups, the renders, and the helpers a list of names missed.
    expect(scan.reads).toEqual(expect.arrayContaining([
      'stores/entity-label-store.ts: lookupTaskLabel', 'stores/entity-label-store.ts: resolveTaskToken', 'stores/entity-label-store.ts: lookupTaskByRef',
      'utils/thread-link-facts.ts: threadLinksOn', 'utils/entity-ref-tags.ts: sourceDisplayName',
      'utils/markdown.ts: renderMarkdownWithRefs', 'utils/markdown.ts: entityRefsToMarkdownLinks', 'utils/id-links.ts: linkAgentIds',
      'components/chat/ChatMessage.tsx: renderInlineMarkdown',
      'components/sessions/diffMarkdownBlocks.ts: markdownBlocksWithLines', 'components/org/thread-opener-from.ts: openerFromStore',
    ]))
  })

  it('a hook that keeps a value made through a reader knows when the reader is another', () => {
    expect(scan.missingDeps, 'the reader is another object after a name it read changed: list it among the hook\'s dependencies, or the hook keeps the old words; a state\'s or a ref\'s first value is made once, so read through the reader as the component draws').toEqual([])
  })

  it('the scan sees a read with no scope, however it is written', () => {
    const unscoped = (more: Record<string, string>) => page(more).unscoped
    // A component with no reader at all.
    expect(unscoped(owner('import { lookupTaskLabel } from \'@/stores/entity-label-store\';', 'export function OwnerName({ id }: { id: string }) { return <span>{lookupTaskLabel(id).title}</span> }')))
      .toEqual({ 'components/Owner.tsx: OwnerName': ['lookupTaskLabel'] })
    // Through a helper, and a helper of a helper, in another file.
    expect(unscoped(owner('import { shout } from \'../utils/names\';', 'export const OwnerName = ({ id }: { id: string }) => <b>{shout(id)}</b>')))
      .toEqual({ 'components/Owner.tsx: OwnerName': ['shout'] })
    // Imported under another name, and through a namespace.
    expect(unscoped(owner('import { lookupTaskLabel as nameOf } from \'@/stores/entity-label-store\';', 'import * as names from \'@/utils/names\';', 'export function OwnerName({ id }: { id: string }) { return <span>{nameOf(id).title}{names.titleOf(id)}</span> }')))
      .toEqual({ 'components/Owner.tsx: OwnerName': ['lookupTaskLabel', 'titleOf'] })
    // Through a file that only exports it again.
    expect(unscoped({ 'utils/index.ts': 'export * from \'./names\';\n', ...owner('import { titleOf } from \'@/utils\';', 'export function useOwnerName(id: string) { return titleOf(id) }') }))
      .toEqual({ 'components/Owner.tsx: useOwnerName': ['titleOf'] })
    // A read above the reader's scope, beside one inside it.
    expect(unscoped(owner(
      'import { useLabelReader } from \'@/hooks/useEntityLabels\';',
      'import { titleOf } from \'@/utils/names\';',
      'export function OwnerName({ id, to }: { id: string; to: string }) {',
      '  const first = titleOf(to);',
      '  const labels = useLabelReader();',
      '  return <span>{first}{labels.read(() => titleOf(id))}</span>',
      '}',
    ))).toEqual({ 'components/Owner.tsx: OwnerName': ['titleOf'] })
    // The store's function handed on as a value.
    expect(unscoped(owner('import { lookupTaskLabel } from \'@/stores/entity-label-store\';', 'export function OwnerNames({ ids }: { ids: string[] }) { return <span>{ids.map(lookupTaskLabel).length}</span> }')))
      .toEqual({ 'components/Owner.tsx: OwnerNames': ['lookupTaskLabel'] })
    // The shared markdown parser, run outside a scope: by its two members, called itself, and its runs imported by name.
    expect(unscoped(owner('import { marked } from \'marked\';', 'export function Words({ text }: { text: string }) { return <div>{String(marked.parse(text))}{String(marked.parseInline(text))}</div> }')))
      .toEqual({ 'components/Owner.tsx: Words': ['marked.parse', 'marked.parse'] })
    expect(unscoped(owner('import { marked as md } from \'marked\';', 'export function Words({ text }: { text: string }) { return <div>{String(md(text))}</div> }')))
      .toEqual({ 'components/Owner.tsx: Words': ['marked.parse'] })
    expect(unscoped(owner('import { parse, parseInline as inline } from \'marked\';', 'export function Words({ text }: { text: string }) { return <div>{String(parse(text))}{String(inline(text))}</div> }')))
      .toEqual({ 'components/Owner.tsx: Words': ['marked.parse', 'marked.parse'] })
    // The parser named and not run reads nothing.
    expect(unscoped(owner('import { marked } from \'marked\';', 'export function Words() { return <div>{typeof marked}{String(marked.defaults)}</div> }'))).toEqual({})

    // And read through the reader, each of them is quiet.
    const right = page(owner(
      'import { useMemo } from \'react\';',
      'import { marked } from \'marked\';',
      'import { useLabelReader, type LabelReader } from \'@/hooks/useEntityLabels\';',
      'import * as names from \'@/utils/names\';',
      'const both = (labels: LabelReader, id: string) => labels.read(() => names.shout(id));',
      'export function OwnerName({ id }: { id: string }) {',
      '  const labels = useLabelReader();',
      '  const title = useMemo(() => labels.read(() => names.titleOf(id) + String(marked(id))), [id, labels]);',
      '  return <span>{title}{both(labels, id)}</span>',
      '}',
    ))
    expect(right.unscoped).toEqual({})
    expect(right.missingDeps).toEqual([])
  })

  it('the scan sees who names a helper that is held, a render too', () => {
    // Held, `titleOf` is reported itself and passes nothing on: `shout` reads nothing now, and neither read of OwnerName is on the list of reads.
    const held = page(owner('import { titleOf, shout } from \'@/utils/names\';', 'export function OwnerName({ id }: { id: string }) { return <span>{titleOf(id)}{shout(id)}</span> }'), ['utils/names.ts: titleOf'])
    expect(held.unscoped).toEqual({ 'utils/names.ts: titleOf': ['lookupTaskLabel'] })
    // So each unit that names it is: the render that calls it is one more name there.
    expect(held.heldBy).toEqual({ 'utils/names.ts: titleOf': ['components/Owner.tsx: OwnerName', 'utils/names.ts: shout'] })
    // Named inside a reader's scope it is listed all the same: the helper notes for the scope, and the list says who relies on that.
    const scoped = page(owner(
      'import { useLabelReader } from \'@/hooks/useEntityLabels\';',
      'import { titleOf } from \'@/utils/names\';',
      'export function OwnerName({ id }: { id: string }) { const labels = useLabelReader(); return <span>{labels.read(() => titleOf(id))}</span> }',
    ), ['utils/names.ts: titleOf'])
    expect(scoped.heldBy).toEqual({ 'utils/names.ts: titleOf': ['components/Owner.tsx: OwnerName', 'utils/names.ts: shout'] })
    // A unit that names it twice is listed twice: a call as it draws beside the click that was listed.
    const twice = page(owner('import { titleOf } from \'@/utils/names\';', 'export function OwnerName({ id }: { id: string }) { return <span onClick={() => alert(titleOf(id))}>{titleOf(id)}</span> }'), ['utils/names.ts: titleOf'])
    expect(twice.heldBy).toEqual({ 'utils/names.ts: titleOf': ['components/Owner.tsx: OwnerName', 'components/Owner.tsx: OwnerName', 'utils/names.ts: shout'] })
    // A held name that is no unit of the tree is in no list: the guard above compares the two.
    expect(page({}, ['utils/names.ts: gone']).heldBy).toEqual({})
  })

  it('the scan sees a hook that keeps what a reader made, however the hook is written', () => {
    // The lines of a component's body, from line 7 of its file.
    const missing = (...body: string[]) => page(owner(
      'import React, { useCallback, useMemo, useRef, useState } from \'react\';',
      'import { useLabelReader, type LabelReader } from \'@/hooks/useEntityLabels\';',
      'import { titleOf } from \'@/utils/names\';',
      'const both = (labels: LabelReader, id: string) => labels.read(() => titleOf(id));',
      'export function OwnerName({ id }: { id: string }) {',
      '  const labels = useLabelReader();',
      ...body,
      '}',
    )).missingDeps
    // A memo that leaves the reader out of its list keeps the old words.
    expect(missing('  return <span>{useMemo(() => labels.read(() => titleOf(id)), [id])}</span>')).toEqual(['components/Owner.tsx:7 labels'])
    // The same memo called as a member of React.
    expect(missing('  return <span>{React.useMemo(() => labels.read(() => titleOf(id)), [id])}</span>')).toEqual(['components/Owner.tsx:7 labels'])
    // The reader handed to a helper inside the memo.
    expect(missing('  return <span>{useMemo(() => both(labels, id), [id])}</span>')).toEqual(['components/Owner.tsx:7 labels'])
    // The function wrapped in a call, in parentheses or under `as`: it is the hook's function all the same.
    expect(missing('  const say = useCallback(debounce(() => { document.title = labels.read(() => titleOf(id)) }, 300), [id]);', '  return <span onClick={say} />'))
      .toEqual(['components/Owner.tsx:7 labels'])
    expect(missing('  return <span>{useMemo((() => labels.read(() => titleOf(id))) as () => string, [id])}</span>')).toEqual(['components/Owner.tsx:7 labels'])
    expect(missing('  React.useEffect(debounce(function () { document.title = both(labels, id) }, 0), [id]);', '  return <span />')).toEqual(['components/Owner.tsx:7 labels'])
    // An effect and a callback, each on its own line; a list that is no list is no list of the reader.
    expect(missing(
      '  React.useEffect(() => { document.title = labels.read(() => titleOf(id)) }, [id]);',
      '  const again = React.useCallback(() => both(labels, id), deps);',
      '  return <span onClick={again} />',
    )).toEqual(['components/Owner.tsx:7 labels', 'components/Owner.tsx:8 labels'])
    // Any other hook that is handed a list.
    expect(missing('  return <span>{useKept(() => labels.read(() => titleOf(id)), [id])}</span>')).toEqual(['components/Owner.tsx:7 labels'])
    // A state's and a ref's first value are made once, whatever they are handed.
    expect(missing('  const [title] = useState(() => labels.read(() => titleOf(id)));', '  return <span>{title}</span>'))
      .toEqual(['components/Owner.tsx:7 labels (useState keeps what it was first given)'])
    expect(missing('  const title = useRef(both(labels, id));', '  return <span>{title.current}</span>'))
      .toEqual(['components/Owner.tsx:7 labels (useRef keeps what it was first given)'])
    expect(missing('  const [title] = React.useState(labels.read(() => titleOf(id)));', '  return <span>{title}</span>'))
      .toEqual(['components/Owner.tsx:7 labels (useState keeps what it was first given)'])
    // The reader listed, and a hook with no list (it runs its function each time): quiet.
    expect(missing(
      '  const a = useMemo(() => labels.read(() => titleOf(id)), [id, labels]);',
      '  const b = React.useCallback(() => both(labels, id), [labels, id]);',
      '  const c = useEach(() => labels.read(() => titleOf(id)));',
      '  React.useEffect(() => { document.title = labels.read(() => titleOf(id)) });',
      '  const [d] = useState(id);',
      '  const e = useCallback(debounce(() => both(labels, id), 300), [id, labels]);',
      '  return <span onClick={b} onBlur={e}>{a}{c}{d}{labels.read(() => titleOf(id))}</span>',
    )).toEqual([])
  })
})
