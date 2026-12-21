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
 *    with how many such reads it makes, why they need no reader, and what draws them again. A new
 *    one fails; so does one more read in a listed unit, and a listed one that is gone.
 *  - What counts as a read is found, not listed: from the store's own `note` through every helper
 *    that names a reading helper, under whatever name it was imported.
 *  - A memo, an effect or a callback that reads through a reader lists the reader among its
 *    dependencies: the reader is another object after a name it read changed.
 * What it does not see is said in the scan's own header.
 */
import { describe, expect, it } from 'vitest'
import { scanLabelReads } from './helpers/label-read-scan'

/** Why a unit that reads outside a scope needs no reader, and what draws its words again. */
interface Held { reads: number; why: string; drawnAgainBy: string }

const NOTE_EDITOR = {
  why: 'a note\'s text becomes the editor\'s document when it is loaded, pasted or merged from the disk, and is compared with it at a save: tags become links named once',
  drawnAgainBy: 'nothing, on purpose: the document is the user\'s working copy and is not rewritten for a name; the next load of the note reads the names again',
}

/**
 * The units that read the store outside any reader's scope, as they stood on 2026-12-21. Four of
 * them show a name and are told by nobody (`drawnAgainBy` says so); none of the four had a label
 * hook before readers either (2b23e26542), so none is worse for the scope rule.
 */
const HELD: Record<string, Held> = {
  'components/board/TaskBoardPane.tsx: TaskBoardPane': {
    reads: 2,
    why: 'a message as it is sent from the dock (a click): rendered once so the frame can show it at once',
    drawnAgainBy: 'the pane\'s own reader: the stored message is rendered in `renderedText` through labels.read, and every data post hands the frame that table whole',
  },
  'components/chat/ChatInput.tsx: ChatInputBody': {
    reads: 3,
    why: 'a tag becomes the box\'s own token when text enters the box (a draft restored, a prefill, a paste): the token\'s words are the user\'s text from then on',
    drawnAgainBy: 'nothing to draw: the box holds text',
  },
  'components/chat/ChatMessage.tsx: ChatMessageInner': {
    reads: 1,
    why: 'the first line of a compaction row (specialChatRow), a row with no hooks of its own: a reader here would be one more subscription for every row of every chat',
    drawnAgainBy: 'NOBODY: a name in that line reads as it did when the row was drawn. The same before readers (no label hook on 2b23e26542)',
  },
  'components/chat/useComposerPills.ts: useComposerPills': {
    reads: 1,
    why: 'the pills over the composer\'s text: a source\'s name is read to tell it from the token\'s own words',
    drawnAgainBy: 'the composer\'s next change of text or references; a source\'s name that comes later is told to NOBODY here. The same before readers (a source\'s name told nobody on 2b23e26542)',
  },
  'components/common/FileMarkdownEditor.tsx: FileMarkdownEditor': { reads: 3, ...NOTE_EDITOR },
  'components/notes/NotesEditor.tsx: NotesEditor': { reads: 4, ...NOTE_EDITOR },
  'components/notes/useLockedNoteEditor.ts: useLockedNoteEditor': { reads: 4, ...NOTE_EDITOR },
  'hooks/useFieldContent.ts: useFieldContent': { reads: 2, ...NOTE_EDITOR },
  'hooks/useGlobalNotes.ts: useGlobalNotes': { reads: 3, ...NOTE_EDITOR },
  'hooks/useNoteContent.ts: useNoteContent': { reads: 2, ...NOTE_EDITOR },
  'components/org/useBriefFileOpener.tsx: useBriefFileOpener': {
    reads: 1,
    why: 'a click on a path in the Brief: the letter is rendered again to find the block that holds the path',
    drawnAgainBy: 'nothing to draw: the render is read for its paths and thrown away',
  },
  'components/sessions/SessionChatHistory.tsx: SessionChatHistoryView': {
    reads: 1,
    why: 'the task a folded send went to, named in its fold line; the history view takes no reader, since one would draw a whole history for one name',
    drawnAgainBy: 'the history view\'s next draw (a row or a stream frame of its session, a fold opened); while the chat is idle a renamed target is told to NOBODY. The same before readers (no label hook on 2b23e26542)',
  },
  'contexts/notifications/NotificationProvider.tsx: NotificationProvider': {
    reads: 1,
    why: 'a scheduled job\'s notification, made once as its event comes: a toast and a feed line are plain text',
    drawnAgainBy: 'nothing to draw: the feed keeps the words',
  },
  'pages/MainPage.tsx: MainPage': {
    reads: 1,
    why: 'Save as task (a click): the new task\'s title is the draft\'s first line as it reads then',
    drawnAgainBy: 'nothing to draw: the title is sent to the server',
  },
  'popout/PopoutSession.tsx: PopoutSessionPanel': {
    reads: 1,
    why: 'the popout window\'s title, set in an effect when its session is fetched',
    drawnAgainBy: 'NOBODY: the window\'s title is set once for a session. The same before readers (an effect on the session id alone on 2b23e26542)',
  },
  'utils/markdown.ts: <module>': {
    reads: 3,
    why: 'the renderers the file gives the shared parser as it loads: they run inside marked.parse, which the scan takes for a read wherever it is called',
    drawnAgainBy: 'the reader around the render that ran the parser',
  },
  'utils/markdown.ts: markdownToRichHtml': {
    reads: 1,
    why: 'a copy made at a click: the words go to the clipboard as they read then',
    drawnAgainBy: 'nothing to draw',
  },
  'utils/open-anywhere.ts: useAgentLinkClickFallback': {
    reads: 2,
    why: 'the document\'s one click handler: the links\' switch and the link are read at the click',
    drawnAgainBy: 'nothing to draw',
  },
}

const heldHelpers = new Set(Object.keys(HELD).filter((unit) => /: [a-z]/.test(unit) && !/: use[A-Z]/.test(unit)))
const scan = scanLabelReads(heldHelpers)

/** A page of sources for the scan to read: the store, the hook, and what a case adds. */
const page = (more: Record<string, string>) => scanLabelReads(new Set(), {
  'stores/entity-label-store.ts': 'function note(key: string) { void key }\nexport function lookupTaskLabel(id: string) { note(id); return { title: id } }\n',
  'hooks/useEntityLabels.ts': 'export interface LabelReader { read<T>(fn: () => T): T }\nexport function useLabelReader(): LabelReader { return { read: (fn) => fn() } }\n',
  'utils/names.ts': 'import { lookupTaskLabel } from \'@/stores/entity-label-store\';\nexport function titleOf(id: string) { return lookupTaskLabel(id).title }\nexport const shout = (id: string) => titleOf(id).toUpperCase()\n',
  ...more,
})

describe('every read of the entity-label store on the render path is some reader\'s', () => {
  it('a unit that reads outside labels.read(...) is listed, with why and what draws it again', () => {
    console.log(`ENTITY-LABEL-READ-SCOPE ${scan.reads.length} units read the store and pass the read on; ${Object.keys(scan.unscoped).length} units read outside a scope (${scan.sites.length} reads)`)
    expect(scan.unscoped, `a read of the label store outside labels.read(() => ...) is noted for nobody, so its component is never told: read it through the component's own reader (const labels = useLabelReader()), or say in HELD why it needs none and what draws it again. The reads:\n${scan.sites.join('\n')}`).toEqual(Object.fromEntries(Object.entries(HELD).map(([unit, held]) => [unit, held.reads])))
    for (const [unit, held] of Object.entries(HELD)) {
      expect(held.why.length, unit).toBeGreaterThan(20)
      expect(held.drawnAgainBy.length, unit).toBeGreaterThan(10)
    }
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
    // A helper that reads is no reader: none of them is a hook or a component.
    expect(scan.reads.filter((unit) => /: (?:use[A-Z]|[A-Z][a-z])/.test(unit))).toEqual([])
  })

  it('a memo, an effect or a callback that reads through a reader lists the reader', () => {
    expect(scan.missingDeps, 'the reader is another object after a name it read changed: list it, or the memo keeps the old words').toEqual([])
  })

  it('the scan sees a reader with no scope, however it is written', () => {
    const unscoped = (more: Record<string, string>) => page(more).unscoped
    // A component with no reader at all.
    expect(unscoped({ 'components/Owner.tsx': 'import { lookupTaskLabel } from \'@/stores/entity-label-store\';\nexport function OwnerName({ id }: { id: string }) { return <span>{lookupTaskLabel(id).title}</span> }\n' }))
      .toEqual({ 'components/Owner.tsx: OwnerName': 1 })
    // Through a helper, and a helper of a helper, in another file.
    expect(unscoped({ 'components/Owner.tsx': 'import { shout } from \'../utils/names\';\nexport const OwnerName = ({ id }: { id: string }) => <b>{shout(id)}</b>\n' }))
      .toEqual({ 'components/Owner.tsx: OwnerName': 1 })
    // Imported under another name, and through a namespace.
    expect(unscoped({ 'components/Owner.tsx': 'import { lookupTaskLabel as nameOf } from \'@/stores/entity-label-store\';\nimport * as names from \'@/utils/names\';\nexport function OwnerName({ id }: { id: string }) { return <span>{nameOf(id).title}{names.titleOf(id)}</span> }\n' }))
      .toEqual({ 'components/Owner.tsx: OwnerName': 2 })
    // Through a file that only exports it again.
    expect(unscoped({
      'utils/index.ts': 'export * from \'./names\';\n',
      'components/Owner.tsx': 'import { titleOf } from \'@/utils\';\nexport function useOwnerName(id: string) { return titleOf(id) }\n',
    })).toEqual({ 'components/Owner.tsx: useOwnerName': 1 })
    // A read above the reader's scope, beside one inside it.
    expect(unscoped({ 'components/Owner.tsx': 'import { useLabelReader } from \'@/hooks/useEntityLabels\';\nimport { titleOf } from \'@/utils/names\';\nexport function OwnerName({ id, to }: { id: string; to: string }) {\n  const first = titleOf(to);\n  const labels = useLabelReader();\n  return <span>{first}{labels.read(() => titleOf(id))}</span>\n}\n' }))
      .toEqual({ 'components/Owner.tsx: OwnerName': 1 })
    // The store's function handed on as a value.
    expect(unscoped({ 'components/Owner.tsx': 'import { lookupTaskLabel } from \'@/stores/entity-label-store\';\nexport function OwnerNames({ ids }: { ids: string[] }) { return <span>{ids.map(lookupTaskLabel).length}</span> }\n' }))
      .toEqual({ 'components/Owner.tsx: OwnerNames': 1 })
    // The shared markdown parser, run outside a scope.
    expect(unscoped({ 'components/Owner.tsx': 'import { marked } from \'marked\';\nexport function Words({ text }: { text: string }) { return <div>{String(marked.parse(text))}</div> }\n' }))
      .toEqual({ 'components/Owner.tsx: Words': 1 })

    // And read through the reader, each of them is quiet.
    const right = page({ 'components/Owner.tsx': 'import { useMemo } from \'react\';\nimport { useLabelReader, type LabelReader } from \'@/hooks/useEntityLabels\';\nimport * as names from \'@/utils/names\';\nconst both = (labels: LabelReader, id: string) => labels.read(() => names.shout(id));\nexport function OwnerName({ id }: { id: string }) {\n  const labels = useLabelReader();\n  const title = useMemo(() => labels.read(() => names.titleOf(id)), [id, labels]);\n  return <span>{title}{both(labels, id)}</span>\n}\n' })
    expect(right.unscoped).toEqual({})
    expect(right.missingDeps).toEqual([])
    // A memo that leaves the reader out of its list keeps the old words.
    const stale = page({ 'components/Owner.tsx': 'import { useMemo } from \'react\';\nimport { useLabelReader } from \'@/hooks/useEntityLabels\';\nimport { titleOf } from \'@/utils/names\';\nexport function OwnerName({ id }: { id: string }) {\n  const labels = useLabelReader();\n  const title = useMemo(() => labels.read(() => titleOf(id)), [id]);\n  return <span>{title}</span>\n}\n' })
    expect(stale.missingDeps).toEqual(['components/Owner.tsx:6 labels'])
  })
})
