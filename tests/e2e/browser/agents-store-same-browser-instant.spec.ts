/**
 * One browser, one agent-definition store.
 *
 * /agents (the management page) and Home's agent switcher held independent
 * private copies with no event between them, so renaming an agent on /agents
 * left Home showing the old name until a full page reload: MainPage never
 * unmounts, so its own mount fetch never ran again.
 *
 * Home shows the console agents in the quick question slot: its ≡ opens the
 * asks drawer, whose title is the agent switcher, and the switcher unfolds one
 * row per agent with its name (web/src/components/chat/AskWalnutDrawer.tsx).
 *
 * Both assertions navigate with real sidebar clicks and never reload.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { openAskWalnutDrawer, openChatOnLoad } from './draft-helpers'
import { expectTitleOnKeysLine } from './header-line'

const API = `http://localhost:${process.env.PW_TEST_PORT ?? 3457}`

async function createAgentViaApi(name: string): Promise<{ id: string; name: string }> {
  const id = `pw-agents-store-${Math.random().toString(36).slice(2, 8)}`
  const res = await fetch(`${API}/api/agents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, name, runner: 'embedded', console: true, description: 'store sync fixture' }),
  })
  if (!res.ok) throw new Error(`POST agent failed: ${res.status} ${await res.text()}`)
  const body = (await res.json()) as { agent: { id: string; name: string } }
  return body.agent
}

async function deleteAgentViaApi(id: string): Promise<void> {
  await fetch(`${API}/api/agents/${id}`, { method: 'DELETE' }).catch(() => {})
}

// The quick question slot is shown on Home (it is the agent switcher's home).
test.beforeEach(async ({ page }) => { await openChatOnLoad(page) })

/** Home's quick question slot: the drawer is an overlay inside it, never a portal. */
const slot = (page: Page): Locator => page.locator('.main-page-chat [data-testid="ask-walnut-slot"]')

/**
 * Open Home's agent switcher (the ≡ drawer's title) and return the agent's row name.
 * Every row of the unfolded list is one console agent; the fixture agent is one.
 */
async function openAgentSwitcher(page: Page, agentId: string): Promise<Locator> {
  await expect(slot(page)).toBeVisible({ timeout: 30_000 })
  const drawer = await openAskWalnutDrawer(page)
  const agentSwitch = slot(page).getByTestId('ask-walnut-agent-switch')
  await expect(agentSwitch).toBeVisible()
  await agentSwitch.click()
  await expect(agentSwitch).toHaveAttribute('aria-expanded', 'true')
  await expect(drawer.getByTestId('ask-walnut-agent-list')).toBeVisible()
  return drawer.locator(`[data-testid="ask-walnut-agent-item"][data-agent-id="${agentId}"] .ask-walnut-agent-name`)
}

/** Escape peels the drawer one layer at a time: the agent list folds, then the drawer closes. */
async function closeAgentSwitcher(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  await expect(slot(page).getByTestId('ask-walnut-agent-list')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(slot(page).getByTestId('ask-walnut-drawer')).toHaveCount(0)
}

async function gotoAgentsPage(page: Page): Promise<void> {
  await page.locator('.sidebar a[href^="/settings"]').first().click()
  const navLink = page.getByTestId('settings-nav-agents')
  await expect(navLink).toBeVisible({ timeout: 30_000 })
  // Settings is a heavy page; under machine load the first click can land before
  // the link is wired, so keep clicking until the route actually changes.
  await expect.poll(async () => {
    if (!page.url().includes('/agents')) {
      await navLink.click({ timeout: 5000 }).catch(() => { /* re-render swapped the node */ })
    }
    return page.url()
  }, { timeout: 30_000 }).toContain('/agents')
  await expect(page.locator('.page-title')).toContainText('Agents', { timeout: 20_000 })
}

test('renaming an agent on /agents reaches the home switcher without a reload', async ({ page }) => {
  const original = `Store Sync Agent ${Date.now()}`
  const agent = await createAgentViaApi(original)
  const renamed = `${original} renamed`

  try {
    await page.goto('/')
    await page.waitForLoadState('networkidle')

    const before = await openAgentSwitcher(page, agent.id)
    await expect(before).toHaveText(original)
    await closeAgentSwitcher(page)

    await gotoAgentsPage(page)
    const card = page.locator(`.agent-card[data-agent-id="${agent.id}"]`)
    await expect(card).toBeVisible({ timeout: 15_000 })
    await card.locator('.agent-menu-btn').click()
    await card.locator('.agent-menu-item', { hasText: 'Edit' }).click()

    const form = page.locator('.agent-form')
    await expect(form).toBeVisible()
    await page.locator('#agent-name').fill(renamed)
    await form.locator('button[type="submit"]').click()
    await expect(form).toHaveCount(0, { timeout: 15_000 })
    await expect(page.locator(`.agent-card[data-agent-id="${agent.id}"]`)).toContainText(renamed)

    // Back home through the sidebar, no reload, so the switcher can only be
    // right if it reads the same list the page just wrote.
    await page.locator('.sidebar a[href="/"]').first().click()
    const after = await openAgentSwitcher(page, agent.id)
    await expect(after).toHaveText(renamed)
    await expect(slot(page).locator('.ask-walnut-agent-name').filter({ hasText: new RegExp(`^${original}$`) })).toHaveCount(0)
    await closeAgentSwitcher(page)
  } finally {
    await deleteAgentViaApi(agent.id)
  }
})

test('an agent created outside the browser appears on /agents live', async ({ page }) => {
  // The server announces agent writes (`agents:changed`), so a second client — or
  // the Personal AI's agent_create tool — reaches an open page without a reload.
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  await gotoAgentsPage(page)

  const name = `Store Push Agent ${Date.now()}`
  const agent = await createAgentViaApi(name)
  try {
    await expect(page.locator(`.agent-card[data-agent-id="${agent.id}"]`)).toBeVisible({ timeout: 15_000 })
    await expect(page.locator(`.agent-card[data-agent-id="${agent.id}"]`)).toContainText(name)
    // The card's name and its menu key stand on one line.
    await expectTitleOnKeysLine(page.locator(`.agent-card[data-agent-id="${agent.id}"] .agent-card-header`), "an agent card's head")
  } finally {
    await deleteAgentViaApi(agent.id)
  }
})
