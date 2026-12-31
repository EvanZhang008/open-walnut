import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../..')
const swift = (file: string) => fs.readFileSync(path.join(root, 'ios-native', file), 'utf8')

describe('Inbox native item parity and execution boundaries', () => {
  it('renders initial and agent reply blocks without changing the whole-letter decision', () => {
    const reader = swift('Walnut/Views/Inbox/LetterReaderView.swift')
    const thread = swift('Walnut/Views/Inbox/LetterThreadView.swift')
    expect(reader.indexOf('bodySection(letter)')).toBeLessThan(reader.indexOf('EmailItemsView('))
    expect(reader).toContain('items: letter.items ?? []')
    expect(thread).toContain('if !entry.isHuman')
    expect(thread).toContain('items: entry.items ?? []')
    expect(reader).toContain('Ask AI decision')
    expect(reader).toContain('InboxItemAction.aiLabel(action.label)')
    expect(reader).toContain('They do not directly change email or tasks.')
    // A letter whose press Walnut carries out itself says so on both surfaces.
    const web = fs.readFileSync(path.join(root, 'web/src/components/inbox/LetterView.tsx'), 'utf8')
    for (const surface of [reader, web]) expect(surface).toContain('Walnut does what the button says as soon as you press it.')
  })
  it('uses prepare and execute with no arbitrary invoke or client op arguments', () => {
    const api = swift('Walnut/API/WalnutAPIInboxItems.swift')
    expect(api).toContain('/prepare')
    expect(api).toContain('/execution')
    expect(api).toContain('/execute')
    expect(api).not.toContain('/actions/invoke')
    expect(api).not.toContain('retrySafe: true')
    expect(api).not.toContain('mail_read')
    expect(api).toContain('request.setValue("remote-http", forHTTPHeaderField: "x-walnut-origin")')
    expect(api).not.toContain('perform(request)')
    expect(api).toContain('withAllowedCharacters: .alphanumerics')
    const request = swift('Walnut/API/ModelsInboxItems.swift').split('struct InboxItemExecuteRequest:')[1].split('struct InboxItemExecutionResponse:')[0]
    expect(request).toContain('planId')
    expect(request).not.toContain('args')
    expect(request).not.toContain('source')
    expect(request).not.toContain('taskId')
  })
  it('has independent recovery, fixed status seats and explicit server restrictions', () => {
    const store = swift('Walnut/Stores/InboxItemStore.swift')
    const card = swift('Walnut/Views/Inbox/EmailItemCard.swift')
    expect(store).toContain('s.unknownRequests[lane]')
    expect(store).toContain('r.requestIds?.contains(request)')
    expect(store).toContain('receipt.revision > result[i].revision')
    expect(store).toContain('s.source == result.source')
    expect(store).toContain('Available on Mac only')
    expect(card).toContain('store.markReadRestriction(key)')
    expect(card).toContain('Current task status:')
    expect(card).toContain('Color.clear.frame(height: targetHeight)')
    expect(card).not.toContain('Open email')
  })
  it('queries coalesce and stop in background, preserve drafts and use short deadlines', () => {
    const store = swift('Walnut/Stores/InboxItemStore.swift')
    expect(store).toContain('inFlightQueries[key]')
    expect(store).toContain('pendingQueryDelays = [1, 2, 5, 10, 12]')
    expect(store).toContain('queryGeneration += 1')
    expect(store).toContain('generation == queryGeneration')
    expect(store).toContain('currentTaskStale = true')
    expect(swift('Walnut/API/WalnutAPIInboxItems.swift')).toContain('timeout: 10')
  })
  it('task preview and existing-work details use only exact-ID reads', () => {
    const preview = swift('Walnut/Views/Inbox/InboxItemTaskPreview.swift')
    const selector = swift('Walnut/Views/Inbox/InboxItemTaskSelector.swift')
    expect(preview).toContain('guard value.id == candidate.id')
    // Open task opens that exact task's conversation through the one opener every task tap
    // uses (TaskSessionSheet reads the task by id and starts nothing), never a second sheet.
    for (const source of [preview, selector]) {
      expect(source).toContain('TaskSessionSheet(target: destination)')
      expect(source).not.toContain('InboxItemReadOnlyTaskSheet')
      expect(source).not.toContain('updateTask')
      expect(source).not.toContain('task_start')
    }
    const opener = swift('Walnut/Views/Tasks/TaskSessionSheet.swift')
    expect(opener).not.toContain('updateTask')
    expect(opener).not.toContain('startTask')
  })
  it('confirmation discovery is read-only, closing does not cancel and create entry locks after binding', () => {
    const confirmation = swift('Walnut/Views/Inbox/InboxItemConfirmation.swift')
    expect(confirmation).toContain('retry ? draft.input : InboxFrozenInput(selectedTaskId:')
    expect(confirmation).toContain('safeAreaInset(edge: .bottom)')
    expect(confirmation).not.toContain('interactiveDismissDisabled')
    expect(confirmation).toContain('state.submittedPlans.contains(plan.id)')
    expect(swift('Walnut/Views/Inbox/EmailItemCard.swift')).toContain('let taskBound = lane == "task" && receipt?.hasCreatedTask == true')
  })
  it('scrolling item sheets carry the existing page background and navigation scheme', () => {
    const confirmation = swift('Walnut/Views/Inbox/InboxItemConfirmation.swift')
    const preview = swift('Walnut/Views/Inbox/InboxItemTaskPreview.swift')
    for (const source of [confirmation, preview]) {
      expect(source).toContain('@Environment(\\.colorScheme) private var colorScheme')
      expect(source).toContain('.barPage(Color(uiColor: .systemBackground))')
      expect(source).toContain('.toolbarColorScheme(colorScheme, for: .navigationBar)')
    }
    // One page here: the task it opens is TaskSessionSheet, which draws its own.
    expect(preview.match(/\.barPage\(Color\(uiColor: \.systemBackground\)\)/g)).toHaveLength(1)
  })
  it('primary item actions take the family primary button, which dims when disabled', () => {
    const confirmation = swift('Walnut/Views/Inbox/InboxItemConfirmation.swift')
    const selector = swift('Walnut/Views/Inbox/InboxItemTaskSelector.swift')
    // The design system's primary (WalnutButtonStyle), never a button style of the inbox's own.
    const style = '.buttonStyle(.walnut(.primary, fullWidth: true))'
    expect(confirmation.split(style)).toHaveLength(3)
    expect(selector).toContain(style)
    expect(confirmation + selector).not.toContain('InboxItemPrimaryButtonStyle')
    expect(confirmation).not.toContain('.buttonStyle(.borderedProminent)')
    expect(selector).not.toContain('.buttonStyle(.borderedProminent)')
    expect(confirmation).toContain('let enabled = !state.busy.contains("task") && state.preparedInput == store.draft(key).input && !state.submittedPlans.contains(plan.id)')
    expect(confirmation).toContain('let enabled = !state.busy.contains("prepare") && canReview(state)')
    expect(selector).toContain('let enabled = !loading && error == nil && store.draft(key).selected?.canAttach == true')
    expect(confirmation.match(/\.disabled\(!enabled\)/g)).toHaveLength(2)
    expect(selector).toContain('.disabled(!enabled)')
  })
  it('focused goal editing stays in a bounded viewport above the keyboard footer', () => {
    const confirmation = swift('Walnut/Views/Inbox/InboxItemConfirmation.swift')
    expect(confirmation).toContain('@FocusState private var goalFocused: Bool')
    expect(confirmation).toContain('GeometryReader { viewport in')
    expect(confirmation).toContain('ScrollViewReader { proxy in')
    expect(confirmation).toContain('.frame(height: min(160, max(0, viewport.size.height - 32)))')
    // The scroll anchor is the voice field wrapped around the focused editor (2026-10-28, the
    // mic on every box): its content is the TextEditor whose modifiers focus it, and the id
    // goes on the field right after that content closes.
    expect(confirmation).toMatch(/VoiceDictationField\((?:(?!VoiceDictationField)[\s\S])*?\)\s*\{\s*TextEditor\([^\n]*\n(?:\s*\.[^\n]*\n)*?\s*\.focused\(\$goalFocused\)\n(?:\s*\.[^\n]*\n)*\s*\}\n\s*\.id\(goalAnchor\)/)
    expect(confirmation).toContain('.task(id: viewport.size.height)')
    expect(confirmation).toContain('guard !Task.isCancelled else { return }')
    expect(confirmation).toContain('if goalFocused { proxy.scrollTo(goalAnchor, anchor: .bottom) }')
    expect(confirmation).not.toContain('TextEditor(text: field(\\.goal)).frame(minHeight: 140)')
  })
  it('runner refuses implicit booted devices and live pairing and serializes tests', () => {
    const runner = swift('tests/ui/run-ui-tests.sh')
    expect(runner).toContain('WALNUT_UITEST_GATE_UDID')
    expect(runner).toContain('WALNUT_UITEST_ISOLATED')
    expect(runner).toContain('u.port not in (3456, 3457)')
    expect(runner).toContain('-parallel-testing-enabled NO')
    const fixtureRunner = swift('tests/ui/run-inbox-items-ui.sh')
    expect(fixtureRunner).toContain('${WALNUT_UITEST_UDID:?')
    expect(fixtureRunner).not.toContain('simctl list devices booted')
    const fixture = swift('tests/ui/inbox-items-server.ts')
    expect(fixture).toContain('createMockDaemon')
    expect(fixture).toContain('startServer({ port: 0, dev: true })')
    expect(fixture).toContain('registerInboxMailSource')
    expect(fixture).toContain('WALNUT_DAEMON_DIR')
  })
})
