import { expect, test } from '@playwright/test';
import { loadHome } from './draft-helpers';
import { isolateUiPrefs } from './todo-panel-helpers';
import { discoverBrowserFixture } from './codex-test-audit';
import { nodeSays } from './thread-reply-card-helpers';

// An Org row draws only its avatar, its name and a dot; its line is in its hover.
const hoverHas = (text: string) => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

test.setTimeout(180_000);
test('a linked review decision has one task ask and a lead-thread pointer that restores after owner changes', async ({ page, request }, testInfo) => {
  const stamp = `${Date.now().toString(36)}-${process.pid}`;
  const project = `One decision ${stamp}`;
  const made: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const create = async (title: string) => {
    const res = await request.post('/api/tasks', { data: { title, project, source: 'local' } });
    expect(res.ok(), await res.text()).toBe(true);
    const id = (await res.json()).task.id as string;
    made.push(id); return id;
  };
  const ask = 'Submit the library shelf label plan for front and back rooms?';
  try {
    const leadRes = await request.post('/api/v1/org/projects', { data: { name: project } });
    expect(leadRes.ok(), await leadRes.text()).toBe(true);
    const lead = (await leadRes.json()).task.id as string; made.push(lead);
    const owner = await create('Shelf label owner');
    const { fixtureRoot } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457));
    const start = await request.post('/api/sessions/quick-start', { data: { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Ready.', taskId: lead } });
    expect(start.ok(), await start.text()).toBe(true);
    // Seed a thread before its task asks: a check made only when the thread is written misses this order.
    const thRes = await request.post(`/api/v1/tasks/${lead}/threads/open`, { data: { title: 'Library room label plan', text: 'The request needs a shelf label plan.', from: 'task', state: 'needs', tasks: [owner] } });
    expect(thRes.ok(), await thRes.text()).toBe(true);
    const thread = (await thRes.json()).thread.id as string;
    await nodeSays(request, lead, thread, { ask, reply: `${ask} The plan covers both room kinds.`, tasks: [owner] });
    const set = await request.put(`/api/v1/tasks/${owner}/report`, { data: { state: 'needs', ask, user_kind: 'outward', user_kind_why: 'The person decides this submission.' } });
    expect(set.ok(), await set.text()).toBe(true);
    await expect.poll(async () => (await (await request.get(`/api/tasks/${owner}`)).json()).task?.user_status?.state).toBe('needs');
    // Close words make no pointer: the lead says itself that this task asks it.
    await nodeSays(request, lead, thread, { ask_owner: owner });
    await isolateUiPrefs(page);
    await page.addInitScript(() => localStorage.setItem('open-walnut-view:org.threads.showInProgress', 'true'));
    await loadHome(page);
    await page.getByTestId('sidebar-org').click();
    await page.locator(`[data-testid="org-channel"][data-key="project:${project.toLowerCase()}"]`).click();
    const card = page.locator(`[data-testid="org-thread"][data-thread-id="${thread}"]`);
    await expect(card).toBeVisible();
    await expect(card).toContainText('Shelf label owner');
    await expect(card.getByTestId('org-thread-state')).not.toHaveText('Needs you');
    await expect(card.getByTestId('org-thread-reply')).toHaveCount(0);
    await expect(card.getByTestId('org-thread-task')).toHaveCount(0);
    await expect(card).not.toContainText(ask);
    await expect(page.locator(`[data-testid="org-channel"][data-key="project:${project.toLowerCase()}"]`)).toHaveAttribute('title', hoverHas('Asked in Shelf label owner'));
    // Ordinary user navigation, scrolling and opening the conversation keep the owning task intact.
    await card.scrollIntoViewIfNeeded();
    await page.setViewportSize({ width: 1100, height: 800 });
    await card.getByTestId('org-thread-history').click();
    await expect(card.getByTestId('org-thread-messages')).toBeVisible();
    await card.getByTestId('org-thread-history').click();
    await expect(card.getByTestId('org-thread-messages')).toHaveCount(0);
    const link = card.getByTestId('org-thread-asked-in-task');
    await expect(link).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('pointer-card.png') });
    await link.click();
    await expect.poll(async () => (await (await request.get(`/api/tasks/${owner}`)).json()).task?.user_status?.state).toBe('needs');
    await page.getByTestId('sidebar-org').click();
    await page.locator(`[data-testid="org-channel"][data-key="project:${project.toLowerCase()}"]`).click();
    const changed = await request.put(`/api/v1/tasks/${owner}/report`, { data: { state: 'needs', ask: 'Choose the start time for the paper-boat race?', ask_id: 'new', user_kind: 'user_own', user_kind_why: 'A separate scheduling choice.' } });
    expect(changed.ok(), await changed.text()).toBe(true);
    await expect.poll(async () => (await (await request.get(`/api/v1/tasks/${lead}/threads/${thread}`)).json()).thread?.askedIn).toBeUndefined();
    await expect(card.getByTestId('org-thread-state')).toHaveText('Needs you');
    await page.reload();
    await expect(card.getByTestId('org-thread-state')).toHaveText('Needs you');
    await expect(card.getByTestId('org-thread-reply')).toContainText(ask);
    await page.screenshot({ path: testInfo.outputPath('restored-ask.png') });
    expect(errors).toEqual([]);
  } finally {
    for (const id of made.reverse()) await request.delete(`/api/tasks/${id}?force=true`);
  }
});

test('a lead entry distinguishes a worker decision from a result, an answer and its own decision', async ({ page, request }, testInfo) => {
  const project = `Decision actions ${Date.now().toString(36)}-${process.pid}`;
  const made: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const statuses = new Map<string, Record<string, unknown>>();
  try {
    const leadRes = await request.post('/api/v1/org/projects', { data: { name: project } });
    expect(leadRes.ok(), await leadRes.text()).toBe(true);
    const lead = (await leadRes.json()).task.id as string; made.push(lead);
    const ownerRes = await request.post('/api/tasks', { data: { title: 'Decision action owner', project, source: 'local' } });
    expect(ownerRes.ok(), await ownerRes.text()).toBe(true);
    const owner = (await ownerRes.json()).task.id as string; made.push(owner);
    // The renderer consumes derived statuses, not the report writer. Override only this test's
    // rows, including the legacy read shape, without editing the fixture's stored user statuses.
    await page.route((url) => url.pathname.endsWith('/api/tasks'), async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      for (const task of body.tasks) {
        const status = statuses.get(task.id);
        if (status) { task.user_status = status; task.phase = status.state === 'working' ? 'IN_PROGRESS' : 'NEED_ACTION'; }
      }
      await route.fulfill({ response, json: body });
    });
    const quiet = { state: 'working', now: 'Ready', at: new Date().toISOString() };
    statuses.set(lead, quiet);
    statuses.set(owner, { state: 'needs', source: 'session', ask: 'Choose one supplier?', at: new Date().toISOString() });
    await isolateUiPrefs(page);
    await page.setViewportSize({ width: 1100, height: 800 });
    await loadHome(page);
    await page.getByTestId('sidebar-org').click();
    const channel = page.locator(`[data-testid="org-channel"][data-key="project:${project.toLowerCase()}"]`);
    await channel.click();
    await expect(channel).toHaveAttribute('title', hoverHas('Asked in Decision action owner'));
    await expect(channel).not.toHaveAttribute('title', hoverHas('Choose one supplier?'));
    for (const [status, line] of [
      [{ state: 'read', toRead: 'result', waitingOn: 'The result is ready' }, 'Can close: The result is ready'],
      [{ state: 'waiting', toRead: 'answer', waitingOn: 'It answered your question' }, 'Take a look: It answered your question'],
    ] as const) {
      statuses.set(owner, { ...status, at: new Date().toISOString() });
      await page.reload();
      await expect(channel).toHaveAttribute('title', hoverHas(line));
      await expect(channel).not.toHaveAttribute('title', hoverHas('Asked in'));
      await channel.click();
      await expect(channel).toHaveAttribute('title', hoverHas(line));
      await channel.screenshot({ path: testInfo.outputPath(`${status.toRead}-action.png`) });
      await expect(channel).toHaveAttribute('title', hoverHas(line));
    }
    statuses.set(owner, quiet);
    statuses.set(lead, { state: 'needs', source: 'session', ask: 'Choose the garden layout?', at: new Date().toISOString() });
    await page.reload();
    await expect(channel).toHaveAttribute('title', hoverHas('Decide: Choose the garden layout?'));
    await expect(channel).not.toHaveAttribute('title', hoverHas('Asked in'));
    await channel.click();
    await page.screenshot({ path: testInfo.outputPath('own-decision.png') });
    expect(errors).toEqual([]);
  } finally {
    for (const id of made.reverse()) await request.delete(`/api/tasks/${id}?force=true`);
  }
});
