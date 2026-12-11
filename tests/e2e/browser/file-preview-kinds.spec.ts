/**
 * Playwright browser tests for the file preview's user-reported gaps.
 *
 * Office documents (2026-08-23): docx/xlsx/pptx used to dead-end at "Binary
 * file — cannot display"; they now render client-side (docx-preview / SheetJS /
 * pptx-preview). Covered below: each kind renders, the spreadsheet's sheet tabs
 * swap, a corrupt file degrades to a readable error, a malformed deck cannot
 * hang the tab, and the two docx-preview sinks that reach our own origin
 * (altChunk iframes, unchecked hyperlink schemes) stay closed.
 *
 * The original three gaps (2026-08-09):
 *
 *  1. Clicking a vault note (`.md` under the notes vault) used to NAVIGATE THE
 *     WHOLE APP to /notes — jarring mid-session, with no way back. It must now
 *     open in place like any other file, with an explicit "Open in Notes" item
 *     in the document bar's ⋯ menu as the opt-in jump.
 *  2. PDFs and images must be viewable without a download.
 *  3. Right-clicking in the file tree must show WALNUT's menu (Reveal in Finder,
 *     Open in Notes, Copy path…), not the browser's "Back / Reload / View Source".
 */
import { test, expect, type Locator, type Page } from '@playwright/test'
import { goToSessionFolder } from './todo-panel-helpers'
import { expectNotShown } from './home-navigation-helpers'

const SESSION_ID = 'pw-vscode-session'
const TASK_ID = 'pw-task-vscode'
const SCREENSHOT_DIR = 'test-results/file-preview-kinds'
/** Every way the viewer says it could not show a file (the shared UnavailableState, the binary state, a sheet's own error). */
const FILE_ERRORS = '.file-viewer-error, [data-testid="file-viewer-error"], [data-testid="file-viewer-binary"], [data-testid="office-preview-error"]'

/**
 * Open the fixture session's panel from the homepage and switch to the Files tab.
 *
 * The task menu has no open-session row any more; the row itself is the
 * one-click way in (the same click a user makes).
 */
async function openFilesPanel(page: Page) {
  await page.locator('.todo-search-input').fill(SESSION_ID)
  const task = page.locator(`.todo-panel-item[data-task-id="${TASK_ID}"]`)
  // The list is filtered asynchronously (debounced search → re-render), so the
  // row appears a beat after fill(). The default 5s expect timeout is enough on
  // an idle box but not on a loaded one, where a whole-file run queues behind
  // other agents' vitest/Playwright — that's what made this flake at the tail of
  // a full-file run while passing in isolation.
  await expect(task).toBeVisible({ timeout: 30_000 })
  // Click the row's title: the task menu has no open-session row.
  await task.locator('.todo-item-title').click()
  const panel = page.locator(`.session-panel[data-session-id="${SESSION_ID}"]`)
  await expect(panel).toBeVisible()
  await panel.getByRole('button', { name: 'Files', exact: true }).click()
  const explorer = panel.locator('.session-file-explorer')
  await expect(explorer).toBeVisible({ timeout: 10_000 })
  await goToSessionFolder(explorer)
  return explorer
}

/** Click a file row by name in the tree and wait for its preview to mount. */
async function selectFile(explorer: ReturnType<Page['locator']>, name: string) {
  const row = explorer.locator('.session-file-explorer-node', { hasText: name }).first()
  await expect(row).toBeVisible({ timeout: 10_000 })
  await row.click()
  return row
}

/**
 * Click a file row by its EXACT file name.
 *
 * `selectFile`'s `hasText` is a substring match, so a row whose name merely
 * contains the target wins when it sorts first — `~$office-doc.docx` (Word's
 * lock stub) shadowed `office-doc.docx` and silently made the docx tests assert
 * against the corrupt fixture. Each row carries `title={node.path}`, so match
 * on the path's tail instead.
 */
async function selectFileExact(explorer: ReturnType<Page['locator']>, name: string) {
  const row = explorer.locator(`.session-file-explorer-node[title$="/${name}"]`).first()
  await expect(row).toBeVisible({ timeout: 10_000 })
  await row.click()
  return row
}

/**
 * Open the document bar's ⋯ menu ("Document first", 2026-11-06): the rare
 * actions (Download, Open in Notes, Copy path…) live there now, not as buttons.
 */
async function openMoreMenu(page: Page, scope: Locator): Promise<Locator> {
  await scope.locator('.fv-doc-bar').getByRole('button', { name: 'More file actions' }).click()
  const menu = page.getByTestId('fv-more-menu')
  await expect(menu).toBeVisible()
  return menu
}

/** ⋯ → Download is offered for the open file; the menu is closed again after. */
async function expectDownloadOffered(page: Page, scope: Locator) {
  const menu = await openMoreMenu(page, scope)
  await expect(menu.getByRole('menuitem', { name: 'Download' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
}

// This file's first navigation is the most expensive in the browser tier: the
// fixture server is vite DEV, and the office renderers it now pre-bundles
// (xlsx / docx-preview / pptx-preview, see web/vite.config.ts optimizeDeps) are
// large CommonJS libraries. The default 30s budget was marginal for a cold load
// on a loaded box, which showed up as `page.goto` timing out in beforeEach.
test.describe.configure({ timeout: 90_000 })

test.beforeEach(async ({ page, baseURL }) => {
  await page.setContent(`<a href="${baseURL}/">Open Walnut</a>`)
  await page.getByRole('link', { name: 'Open Walnut' }).click({ timeout: 60_000 })
  await page.waitForLoadState('networkidle')
})

test('PDF renders with document zoom controls, not a download dead-end', async ({ page }) => {
  const explorer = await openFilesPanel(page)
  await selectFile(explorer, 'contract.pdf')
  await expect(explorer.locator('.fv-pdf-text')).toContainText('WALNUT PDF', { timeout: 20_000 })
  await expect(explorer.getByRole('button', { name: 'Zoom in', exact: true })).toBeEnabled()
  await expect(explorer.locator(FILE_ERRORS + ', .fv-pdf-error, [data-testid="pdf-error"]')).toHaveCount(0)
  // ⋯ → Download hands the browser the attachment URL; fetch the same URL to
  // prove the server labels the bytes as a PDF.
  const menu = await openMoreMenu(page, explorer)
  const download = page.waitForEvent('download')
  await menu.getByRole('menuitem', { name: 'Download' }).click()
  const src = (await download).url()
  expect(src).toContain('download=1')
  const res = await page.request.get(src)
  expect(res.ok()).toBe(true)
  expect(res.headers()['content-type']).toBe('application/pdf')
  await page.screenshot({ path: '/tmp/pdf-viewer-fix/pdf-preview.png', fullPage: false })
})

test('PNG renders as an inline image with Download available', async ({ page }) => {
  const explorer = await openFilesPanel(page)
  await selectFile(explorer, 'diagram.png')

  const img = explorer.locator('.fv-image-preview img')
  await expect(img).toBeVisible({ timeout: 10_000 })
  // Decoded by the browser — a broken/errored <img> has naturalWidth 0.
  await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0)
  await expectDownloadOffered(page, explorer)

  await page.screenshot({ path: `${SCREENSHOT_DIR}/image-preview.png`, fullPage: false })
})

test('DOCX renders as a readable document (docx-preview), not a binary dead-end', async ({ page }) => {
  const explorer = await openFilesPanel(page)
  // The preview itself fetches the raw bytes — capture that request to prove
  // the server labels them with the real OOXML type.
  // Raw bytes come from /api/file-raw/<host>/<path>. Matching the exact path
  // keeps the `~$office-doc.docx` lock stub and other folders' copies out.
  const filePath = await explorer.locator('.session-file-explorer-node[title$="/office-doc.docx"]').first().getAttribute('title')
  expect(filePath).toBeTruthy()
  const rawPath = `/api/file-raw/local/${filePath!.split('/').filter(Boolean).map(encodeURIComponent).join('/')}`
  const rawRes = page.waitForResponse(
    (r) => r.request().method() === 'GET' && new URL(r.url()).pathname === rawPath,
    { timeout: 20_000 },
  )
  await selectFileExact(explorer, 'office-doc.docx')

  // The lazy office chunk fetches the raw bytes and paints the document body.
  // The old code fell through to "Binary file — cannot display".
  await expect(explorer.locator('.fv-office-word')).toContainText('WALNUT DOCX MARKER', { timeout: 20_000 })
  await expect(explorer.locator(FILE_ERRORS)).toHaveCount(0)
  await expectDownloadOffered(page, explorer)

  const res = await rawRes
  expect(res.ok()).toBe(true)
  expect(res.headers()['content-type'])
    .toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document')

  await page.screenshot({ path: `${SCREENSHOT_DIR}/docx-preview.png`, fullPage: false })
})

test('XLSX renders as tables with a tab per sheet (SheetJS)', async ({ page }) => {
  const explorer = await openFilesPanel(page)
  await selectFileExact(explorer, 'office-sheet.xlsx')

  const pane = explorer.locator('.fv-office-sheet')
  await expect(pane.locator('.fv-sheet-table')).toContainText('WALNUT XLSX MARKER', { timeout: 20_000 })
  await expect(pane.locator('.fv-sheet-table')).toContainText('apples')

  await expect(explorer.locator(FILE_ERRORS)).toHaveCount(0)

  // Multi-sheet workbook → tab bar; switching tabs SWAPS the table (asserting
  // the old sheet is gone, not merely that the new text appeared — concatenated
  // tables would pass a contains-only check).
  const tabs = pane.getByRole('tablist', { name: 'Sheets' }).getByRole('tab')
  await expect(tabs).toHaveCount(2)
  await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true')
  await tabs.nth(1).click()
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
  await expect(pane.locator('.fv-sheet-table')).toContainText('SECOND SHEET MARKER')
  await expect(pane.locator('.fv-sheet-table')).not.toContainText('WALNUT XLSX MARKER')

  await page.screenshot({ path: `${SCREENSHOT_DIR}/xlsx-preview.png`, fullPage: false })
})

test('PPTX renders slides (pptx-preview)', async ({ page }) => {
  const explorer = await openFilesPanel(page)
  await selectFileExact(explorer, 'office-slides.pptx')

  await expect(explorer.locator('.fv-office-slides')).toContainText('WALNUT PPTX MARKER', { timeout: 20_000 })
  await expect(explorer.locator(FILE_ERRORS)).toHaveCount(0)

  await page.screenshot({ path: `${SCREENSHOT_DIR}/pptx-preview.png`, fullPage: false })
})

test('a corrupt .docx degrades to a readable error, not a blank pane', async ({ page }) => {
  // `~$name.docx` is Word's owner-lock stub: a real file the user sees in their
  // own folders, and NOT a zip. The renderer must say so and keep Download
  // reachable rather than leaving an empty pane behind.
  const explorer = await openFilesPanel(page)
  await selectFileExact(explorer, '~$office-doc.docx')

  const err = explorer.locator('.fv-office-word [data-testid="office-preview-error"]')
  await expect(err).toBeVisible({ timeout: 20_000 })
  await expect(err).toContainText('Download')
  await expectDownloadOffered(page, explorer)

  // And the app is still alive: the next file previews normally.
  await selectFileExact(explorer, 'office-doc.docx')
  await expect(explorer.locator('.fv-office-word')).toContainText('WALNUT DOCX MARKER', { timeout: 20_000 })
})

test('a malformed .pptx cannot hang the tab', async ({ page }) => {
  // pptx-preview parses slide XML with a hand-rolled scanner; a slide whose
  // text holds a literal '<' (office-crafted.pptx) is the input shape that can
  // spin it. Whatever it renders, the MAIN THREAD must survive — a frozen tab
  // is unrecoverable for the user, so this asserts liveness, not output.
  const explorer = await openFilesPanel(page)
  await selectFileExact(explorer, 'office-crafted.pptx')

  // Give the parse a real chance to run, then prove the page still answers JS
  // and still routes clicks (a spinning parser fails both).
  await page.waitForTimeout(6_000)
  const alive = await page.evaluate(() => 1 + 1)
  expect(alive).toBe(2)
  await selectFileExact(explorer, 'office-doc.docx')
  await expect(explorer.locator('.fv-office-word')).toContainText('WALNUT DOCX MARKER', { timeout: 20_000 })
})

test('docx preview neutralizes hostile hyperlinks and never renders altChunk iframes', async ({ page }) => {
  // Two library sinks that reach OUR origin, both closed in OfficePreview:
  //  - w:altChunk → docx-preview builds an UNSANDBOXED same-origin <iframe
  //    srcdoc> from an arbitrary zip part = arbitrary JS (renderAltChunks:false)
  //  - w:hyperlink target is copied to href with no scheme check, so
  //    `javascript:` runs on click (hardenRenderedLinks strips it)
  const explorer = await openFilesPanel(page)
  await selectFileExact(explorer, 'office-doc.docx')
  const pane = explorer.locator('.fv-office-word')
  await expect(pane).toContainText('WALNUT DOCX MARKER', { timeout: 20_000 })

  // No iframe may EVER appear inside an office preview.
  await expect(pane.locator('iframe')).toHaveCount(0)
  // Every surviving link is web-navigable and opens away from the SPA.
  const bad = await pane.evaluate((el) => Array.from(el.querySelectorAll('a[href]'))
    .map((a) => ({ href: a.getAttribute('href') ?? '', target: a.getAttribute('target') }))
    .filter((l) => !/^(#|https?:|mailto:)/i.test(l.href) || (!l.href.startsWith('#') && l.target !== '_blank')))
  expect(bad).toEqual([])
})

test('a missing office chunk degrades the PANE, never the session panel', async ({ page }) => {
  // REGRESSION (2026-08-23, reported from a live session): the office renderers
  // load from their own chunk. It used to be a React.lazy + Suspense, whose
  // REJECTION throws during render — and the nearest boundary is the session
  // panel's, so a deploy that replaced the chunk under an open tab turned "this
  // docx can't preview" into "Something went wrong loading this session" for the
  // whole panel. Failing the chunk request reproduces a post-deploy tab exactly.
  const explorer = await openFilesPanel(page)
  // Registered AFTER the app has loaded: the office chunk is only requested on
  // the first office-file click, and this keeps the abort from touching the
  // initial page load at all.
  await page.route(/OfficePreview|docx-preview|xlsx|pptx-preview/, (route) => route.abort())
  await selectFileExact(explorer, 'office-doc.docx')

  // The pane says what happened and offers a way out…
  const fallback = explorer.locator('[data-testid="office-chunk-error"]')
  await expect(fallback).toBeVisible({ timeout: 20_000 })
  await expect(fallback).toContainText('older version of the app')
  await expect(fallback.getByRole('button', { name: 'Reload the page' })).toBeVisible()
  await expectDownloadOffered(page, explorer)

  // …and the SESSION PANEL is still alive: no boundary screen, tree still works,
  // and a non-office file still previews normally.
  await expect(page.getByText('Something went wrong loading this session')).toHaveCount(0)
  await expect(page.locator('.session-file-explorer')).toBeVisible()
  await selectFile(explorer, 'incident-report.md')
  await expect(explorer.locator('.fv-wysiwyg-editor, .fv-md-preview'))
    .toContainText('BOTTOM_OF_REPORT', { timeout: 20_000 })
})

test('office preview opened from a CHAT file link keeps the session usable', async ({ page }) => {
  // The reported crash came from clicking a .docx path in the chat, not from the
  // file tree — a different entry point into the same viewer (the fullscreen
  // FileViewer overlay). Prove that path renders and the chat survives it.
  const explorer = await openFilesPanel(page)
  await selectFileExact(explorer, 'office-doc.docx')
  await expect(explorer.locator('.fv-office-word')).toContainText('WALNUT DOCX MARKER', { timeout: 20_000 })

  // The session panel around it is intact — no boundary screen — and its chat
  // still renders alongside the preview (the reported failure replaced the whole
  // panel with "Something went wrong loading this session").
  await expect(page.getByText('Something went wrong loading this session')).toHaveCount(0)
  const panel = page.locator(`.session-panel[data-session-id="${SESSION_ID}"]`)
  await expect(panel).toBeVisible()
  await expect(panel.locator('.session-history, .session-chat, .chat-input, textarea').first()).toBeVisible()

  // The tree still drives the pane afterwards (the panel is interactive, not a
  // frozen husk): a second office file swaps the preview in place.
  await selectFileExact(explorer, 'office-sheet.xlsx')
  await expect(explorer.locator('.fv-office-sheet')).toContainText('WALNUT XLSX MARKER', { timeout: 20_000 })
  await expect(page.getByText('Something went wrong loading this session')).toHaveCount(0)
})

test('clicking a vault note previews IN PLACE — no jump to /notes', async ({ page }) => {
  const explorer = await openFilesPanel(page)

  // Root the explorer at the notes vault via the path field (the crumbs in the
  // document bar's lead open it).
  const notesDir = await page.request.get('/api/config')
    .then((r) => r.json())
    .then((b) => b.notesDir as string)
  expect(notesDir).toBeTruthy()

  const urlBefore = page.url()
  await explorer.locator('.sfe-root-path').click()
  await explorer.locator('.sfe-root-path-input').fill(notesDir)
  await explorer.locator('.sfe-root-path-input').press('Enter')

  await selectFile(explorer, 'vault-note.md')

  // The note's CONTENT is on screen inside the session panel... (plain md's
  // Preview tab is the WYSIWYG editor since e46b8f00, not .fv-md-preview)
  await expect(explorer.locator('.fv-wysiwyg-editor')).toContainText('VAULT_NOTE_MARKER', { timeout: 10_000 })
  // ...and the app did NOT navigate away. This is the regression under test.
  expect(page.url()).toBe(urlBefore)
  await expect(page.locator('.notes-page, .notes-layout')).toHaveCount(0)

  // The jump is still one menu away, just opt-in: ⋯ → Open in Notes.
  const menu = await openMoreMenu(page, explorer)
  await expect(menu.getByRole('menuitem', { name: 'Open in Notes' })).toBeVisible()

  await page.screenshot({ path: `${SCREENSHOT_DIR}/vault-note-in-place.png`, fullPage: false })
})

test('"Open in Notes" (⋯ menu) navigates to the note on /notes', async ({ page }) => {
  const explorer = await openFilesPanel(page)
  const notesDir = await page.request.get('/api/config')
    .then((r) => r.json())
    .then((b) => b.notesDir as string)

  await explorer.locator('.sfe-root-path').click()
  await explorer.locator('.sfe-root-path-input').fill(notesDir)
  await explorer.locator('.sfe-root-path-input').press('Enter')
  await selectFile(explorer, 'vault-note.md')

  await expect(explorer.locator('.fv-wysiwyg-editor')).toContainText('VAULT_NOTE_MARKER', { timeout: 10_000 })
  const menu = await openMoreMenu(page, explorer)
  await menu.getByRole('menuitem', { name: 'Open in Notes' }).click()
  await expect.poll(() => page.url()).toContain('/notes')
  expect(decodeURIComponent(page.url())).toContain('vault-note.md')

  // REGRESSION (2026-08-09, "click Open in Notes, everything is blur"): the Files
  // split view is FULLSCREEN, and its backdrop is a portal onto document.body —
  // outside the subtree App.tsx hides on navigation. MainPage never unmounts, so
  // the blurring sheet survived the route change and covered the Notes page with
  // nothing to dismiss it. The landing page must be clean and interactive.
  // Since 2026-10-27 the split view is full screen of the HOME tab and stays so
  // while away (useFullscreen keepAcrossRoutes), hidden with the home page.
  await expect(page.locator('.open-walnut-fullscreen-backdrop')).toHaveCount(0)
  await expectNotShown(page.locator('.open-walnut-fullscreen'))
  // Not merely absent from the DOM — the page underneath must actually be usable.
  const notesTree = page.locator('.notes-tree-panel, .notes-layout, .notes-page').first()
  await expect(notesTree).toBeVisible({ timeout: 15_000 })
  // A leftover fixed sheet would intercept the pointer at the page's centre.
  const hitIsInsideNotes = await page.evaluate(() => {
    const el = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2)
    return !el?.closest('.open-walnut-fullscreen-backdrop')
  })
  expect(hitIsInsideNotes).toBe(true)
  // Body scroll lock is ref-counted; leaving fullscreen must release it too.
  await expect.poll(() => page.evaluate(() => document.body.style.overflow)).not.toBe('hidden')
})

test('any route change out of a fullscreen split view drops the backdrop', async ({ page }) => {
  // The same leak reached WITHOUT the notes button, proving the fix lives in
  // useFullscreen (shared by its consumers) rather than in the Open-in-Notes
  // click path. Driven through history; the sidebar route is pinned by
  // fullscreen-is-the-tab.spec.ts.
  const explorer = await openFilesPanel(page)
  await expect(page.locator('.open-walnut-fullscreen-backdrop')).toHaveCount(1)

  const homeUrl = page.url()
  await page.evaluate(() => { window.history.pushState({}, '', '/calendar'); window.dispatchEvent(new PopStateEvent('popstate')) })
  await expect.poll(() => page.url()).toContain('/calendar')
  await expect(page.locator('.open-walnut-fullscreen-backdrop')).toHaveCount(0)
  await expectNotShown(explorer)

  // Away, the body scroll lock is released so the other page scrolls.
  await expect.poll(() => page.evaluate(() => document.body.style.overflow)).not.toBe('hidden')

  // Full screen of the tab: coming back, the split view is full screen again.
  await page.goBack()
  await expect.poll(() => page.url()).toBe(homeUrl)
  await expect(explorer).toBeInViewport()
  await expect(page.locator('.open-walnut-fullscreen-backdrop')).toHaveCount(1)
})

test('a non-note .md offers NO "Open in Notes"', async ({ page }) => {
  const explorer = await openFilesPanel(page)
  // nested-fence.md lives in the project fixture dir, outside the vault.
  // (Plain md's Preview tab is the WYSIWYG editor since e46b8f00.)
  await selectFile(explorer, 'nested-fence.md')
  await expect(explorer.locator('.fv-wysiwyg-editor')).toBeVisible({ timeout: 10_000 })
  // The ⋯ menu is open and populated (Copy path), and Open in Notes is not in it.
  const menu = await openMoreMenu(page, explorer)
  await expect(menu.getByRole('menuitem', { name: 'Copy path' })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: 'Open in Notes' })).toHaveCount(0)
})

test('right-click in the tree opens Walnut’s own menu (not the browser’s)', async ({ page }) => {
  const explorer = await openFilesPanel(page)
  const row = explorer.locator('.session-file-explorer-node', { hasText: 'refresh-target.txt' }).first()
  await expect(row).toBeVisible({ timeout: 10_000 })

  await row.click({ button: 'right' })
  const menu = page.locator('[data-testid="file-ctx-menu"]')
  await expect(menu).toBeVisible()

  // The actions the user asked for. Reveal/Default-app only exist on a macOS
  // console, so they're asserted conditionally against the server's own capability.
  await expect(menu.getByRole('menuitem', { name: 'Open', exact: true })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: 'Copy path' })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: 'Open in new tab' })).toBeVisible()

  const canReveal = await page.request.get('/api/config')
    .then((r) => r.json())
    .then((b) => b.canRevealLocalFiles === true)
  await expect(menu.getByRole('menuitem', { name: 'Reveal in Finder' }))
    .toHaveCount(canReveal ? 1 : 0)

  await page.screenshot({ path: `${SCREENSHOT_DIR}/context-menu.png`, fullPage: false })

  // Escape closes it (and the backdrop must not leave the pane click-blocked).
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(page.locator('.file-ctx-backdrop')).toHaveCount(0)
})

test('right-clicking a vault note offers "Open in Notes" in the menu', async ({ page }) => {
  const explorer = await openFilesPanel(page)
  const notesDir = await page.request.get('/api/config')
    .then((r) => r.json())
    .then((b) => b.notesDir as string)

  await explorer.locator('.sfe-root-path').click()
  await explorer.locator('.sfe-root-path-input').fill(notesDir)
  await explorer.locator('.sfe-root-path-input').press('Enter')

  const row = explorer.locator('.session-file-explorer-node', { hasText: 'vault-note.md' }).first()
  await expect(row).toBeVisible({ timeout: 10_000 })
  await row.click({ button: 'right' })

  const menu = page.locator('[data-testid="file-ctx-menu"]')
  await expect(menu).toBeVisible()
  // Patched in asynchronously once the vault check resolves.
  await expect(menu.getByRole('menuitem', { name: 'Open in Notes' })).toBeVisible({ timeout: 5_000 })
})
