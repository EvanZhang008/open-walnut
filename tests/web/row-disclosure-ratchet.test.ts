/**
 * Every disclosure a chat row draws (a tool run, a tool card, the reasoning, a
 * diff, a details block) keeps its open state in the row-disclosure store, so it
 * stays as the reader left it when the row is drawn again: the live block gives
 * way to its saved row, a person's message sent mid-turn is saved, a subagent's
 * lane becomes its transcript. A row must look the same while it streams and once
 * it is finished, with no flicker or restyling between the two (2026-11-01: an
 * expanded run folded shut when a mid-turn message was saved).
 *
 * The class: open state held in a row component alone. This walks every
 * component a row can draw (the import closure of the row renderers, type-only imports aside) and fails on
 * an open/expanded/collapsed/show state from `useState`, or an uncontrolled
 * `<details>`, unless it is listed below with why it is not a row's disclosure.
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, normalize, relative } from 'node:path'

const WEB = join(__dirname, '../../web/src')
const ROOTS = [
  'components/sessions/SessionMessage.tsx',
  'components/sessions/StreamingBlockView.tsx',
  'components/sessions/LaneTimeline.tsx',
  'components/sessions/WorkflowTranscriptModal.tsx',
  'components/sessions/SessionChatHistory.tsx',
]

/** `file:state` → why it is not a row's disclosure. */
const NOT_ROW_STATE: Record<string, string> = {
  'components/sessions/BashToolCall.tsx:popupOpen': 'a modal over the page, closed on any rebuild by design',
  'components/sessions/PermissionNoteBox.tsx:open': "a toast's or the panel's note box (DenyWithNote), never a chat row; once words are typed the draft keeps it open",
  'components/common/MicButton.tsx:showChevron': 'the composer mic, not a chat row',
  'components/common/MicButton.tsx:dropdownOpen': 'the composer mic menu',
  'components/common/MicButton.tsx:expandedId': 'the composer mic menu',
  'components/sessions/EngineSwitch.tsx:opening': 'a busy flag while the chat of a finished switch opens, over the composer',
  'components/common/SetupBanner.tsx:opening': 'a busy flag while the Claude Code sign-in opens (ClaudeSignIn), not a disclosure',
  // The chat itself: one long-lived component that no handover rebuilds.
  'components/sessions/SessionChatHistory.tsx:firstCheckShown': 'which held blocks show, not a disclosure',
  'components/sessions/SessionChatHistory.tsx:foldOverrides': 'Conversation Mode fold choices, held by the chat itself',
  'components/sessions/SessionChatHistory.tsx:cardOpen': 'the Ask here card over the chat',
  'components/sessions/SessionChatHistory.tsx:mapDoneOpen': 'the thread map beside the chat',
  'components/sessions/ChatEarlierBlock.tsx:expanded': 'how many earlier pages are loaded, saved rows only',
  'components/sessions/WorkflowProgress.tsx:expandedAgent': 'the Background ledger, pinned above the chat',
  'components/sessions/WorkflowProgress.tsx:showScript': 'the Background ledger, pinned above the chat',
  'components/sessions/WorkflowProgress.tsx:collapseOverride': 'the Background ledger, pinned above the chat',
  // Popovers and menus: closed by any rebuild, as a menu is.
  'components/sessions/PassageCommentMarks.tsx:open': 'a passage comment popover',
  'components/sessions/QuotePinPopover.tsx:open': 'a quote-pin popover',
  'components/org/ThreadTaskChips.tsx:open': "the task picker over a thread's card (+ Task)",
  'components/org/OrgThreadSnooze.tsx:open': "the Snooze menu over a thread's card, a portalled layer hung from its key",
  'components/artifacts/ArtifactHead.tsx:open': "the list of what a thread holds, a portalled layer hung from its key",
  'components/tasks/LinkHoverCard.tsx:open': "a link label's hover card, a portalled layer",
  'components/tasks/ChangePill.tsx:open': "a review's card, a portalled layer hung from its label",
  'components/tasks/ChangeDeployView.tsx:openedFolds': "inside a review's card, gone with it",
  'components/tasks/ChangeDeployView.tsx:openStages': "inside a review's card, gone with it",
  'components/common/DatePicker.tsx:open': "a date's month popover, a portalled layer; the Snooze menu draws the month inline, where nothing opens",
  'components/sessions/QuotePinSelectionBar.tsx:commentOpen': 'the selection bar comment box',
  'components/sessions/SessionPinnedToc.tsx:open': 'the pinned-messages menu',
  'components/sessions/ThreadCommentCard.tsx:expanded': 'a comment card in the side thread, not a chat row',
  'components/sessions/ThreadMap.tsx:open': 'the thread map menu',
  'components/sessions/ThreadStackMenu.tsx:open': 'the thread stack menu',
}

function resolveImport(from: string, spec: string): string | null {
  let base: string
  if (spec.startsWith('@/')) base = join(WEB, spec.slice(2))
  else if (spec.startsWith('.')) base = normalize(join(dirname(from), spec))
  else return null
  for (const ext of ['.tsx', '/index.tsx']) if (existsSync(base + ext)) return base + ext
  return null
}

function rowComponentFiles(): string[] {
  const seen = new Set<string>()
  const stack = ROOTS.map((r) => join(WEB, r))
  while (stack.length) {
    const f = stack.pop()!
    if (seen.has(f)) continue
    seen.add(f)
    const src = readFileSync(f, 'utf8')
    // `import type` draws nothing: a row that only names a component's type cannot show its disclosure.
    for (const m of src.matchAll(/(?:import|export)\s(?!type\s)[^'"]*?from\s+['"]([^'"]+)['"]/g)) {
      const r = resolveImport(f, m[1])
      if (r && r.includes('/components/')) stack.push(r)
    }
  }
  return [...seen].map((f) => relative(WEB, f)).sort()
}

describe('row disclosures survive a rebuild', () => {
  const files = rowComponentFiles()

  it('walks the row components', () => {
    for (const f of ['components/sessions/SessionMessage.tsx', 'components/sessions/BashToolCall.tsx', 'components/sessions/SessionOutboundCard.tsx', 'components/sessions/InjectedBannerRow.tsx']) {
      expect(files, `${f} is not reached from the row renderers`).toContain(f)
    }
  })

  it('no open state lives in a row component alone', () => {
    const offenders: string[] = []
    const seenAllowed = new Set<string>()
    for (const f of files) {
      // Comments name tags and states too; only code counts.
      const src = readFileSync(join(WEB, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
      for (const m of src.matchAll(/const \[(\w+),\s*(?:\w*\s*,\s*)?set\w*\]\s*=\s*(?:useState|useSetOnChange|useHeldState)\b/g)) {
        if (!/open|expand|collaps|show|fold/i.test(m[1])) continue
        const key = `${f}:${m[1]}`
        if (NOT_ROW_STATE[key]) { seenAllowed.add(key); continue }
        offenders.push(`${key} (use useRowDisclosure with an id the live row and its saved twin share)`)
      }
      for (const m of src.matchAll(/<details(\s[^>]*)?>/g)) {
        if (/\{\.\.\.|open=/.test(m[1] ?? '')) continue
        offenders.push(`${f}: an uncontrolled <details> (spread useDetailsDisclosure onto it)`)
      }
    }
    expect(offenders).toEqual([])
    // A listed state that is gone is a stale entry.
    expect(Object.keys(NOT_ROW_STATE).filter((k) => !seenAllowed.has(k))).toEqual([])
  })

  it('a state that is true while its row is shut says so, and only such a state does', () => {
    // The store marks a disclosure that goes from shut to open (rowsOpened): the chat brings what
    // opened into view by it. `folded` and `collapsed` are true while shut: unmarked, folding one
    // counted as an opening and showing it again did not (2026-12-14, review: a waiting permission
    // card folded to one line, then "Show", stayed under the composer).
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (
      e.isDirectory() ? walk(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []))
    const wrong: string[] = []
    let shut = 0
    for (const f of walk(WEB)) {
      const src = readFileSync(f, 'utf8')
      for (const m of src.matchAll(/const \[(\w+),\s*\w*\]\s*=\s*useRowDisclosure\(([^\n]*)/g)) {
        const named = /fold|collaps|shut|clos|hid/i.test(m[1])
        const says = /trueIs:\s*'shut'/.test(m[2])
        if (says) shut++
        if (named !== says) wrong.push(`${relative(WEB, f)}: ${m[1]} ${named ? "is true while shut: pass { trueIs: 'shut' }" : "says trueIs: 'shut' but is not named as shut"}`)
      }
    }
    expect(wrong).toEqual([])
    // The scan found the ones it is about.
    expect(shut).toBeGreaterThanOrEqual(3)
  })

  it('every surface that draws session rows gives them their session scope', () => {
    for (const f of ['components/sessions/SessionChatHistory.tsx', 'components/sessions/WorkflowTranscriptModal.tsx']) {
      expect(readFileSync(join(WEB, f), 'utf8'), f).toContain('RowDisclosureScope.Provider')
    }
  })
})
