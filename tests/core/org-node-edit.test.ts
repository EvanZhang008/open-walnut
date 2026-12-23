/**
 * Making a VP or a project from the Org page, naming a VP, and the user's own instructions for
 * the CEO or a VP (src/core/org/org-node-edit.ts; 2026-10-26, the user: "in org chart should be
 * able to create VP or Project ... I can define VP name, some Instruction"). The instructions ride
 * the node's prompt, so a session spawned before an edit is told it with its next message.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createMockConstants } from '../helpers/mock-constants.js';
vi.mock('../../src/constants.js', () => createMockConstants('walnut-org-node-edit'));
import { WALNUT_HOME } from '../../src/constants.js';
import { addTask, deleteProject, getTask, listTasks, taskFollowUpsSettled, updateTask, updateTaskRaw } from '../../src/core/task-manager.js';
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js';
import { buildSessionContext, defaultInstructions } from '../../src/core/sessions/session-context.js';
import { instructionNoticeForSession, noteInstructionNoticeDelivered } from '../../src/core/sessions/instruction-notice.js';
import { createOrgNode, editOrgNode, editProjectVp } from '../../src/core/org/org-node-edit.js';
import { resolveOrgContact } from '../../src/core/org/org-store.js';
import { ORG_INSTRUCTIONS_MAX, buildOrgTree, orgDisplayTitle } from '../../src/core/org/org-tree.js';
import { DEFAULT_ORG_INSTRUCTIONS, orgInstructionsShown } from '../../src/core/org/core-instructions.js';
import { resetCache } from '../../src/core/session-message-queue.js';
import { bus, EventNames } from '../../src/core/event-bus.js';
import { blockLines } from '../helpers/versioned-block.js';

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
  await fs.mkdir(WALNUT_HOME, { recursive: true });
  resetCache();
});

/** A session of `taskId` spawned on today's prompt. */
async function sessionOf(taskId: string, project: string): Promise<string> {
  const sid = randomUUID();
  await createSessionRecord(sid, taskId, project, WALNUT_HOME);
  await updateSessionRecord(sid, { appliedAppendSystemPrompt: (await buildSessionContext(taskId)).systemPrompt });
  return sid;
}

// The task store outlives a test's files: every test takes names of its own.
describe('making a VP or a project on the Org page', () => {
  it('a new project comes with its own VP, named as the user typed it; the title stays the session\'s', async () => {
    const lead = await createOrgNode({ name: 'Garden', vpName: 'Green Thumb VP', instructions: 'Water before nine.' }, false);
    expect(lead).toMatchObject({ org_role: 'lead', project: 'Garden', title: 'Garden VP', org_name: 'Green Thumb' });
    expect(lead.org_vp_only).toBeUndefined();
    expect(lead.org_instructions?.text).toBe('Water before nine.');
    expect(orgDisplayTitle({ ...lead, title: 'Garden lead · weekly watering plan' })).toBe('Green Thumb VP');
    const node = buildOrgTree(await listTasks()).projects.find((p) => p.project === 'Garden');
    expect(node?.lead?.id).toBe(lead.id);
    // A VP name that is the project's own is no name of its own.
    expect((await createOrgNode({ name: 'Herbs', vpName: 'herbs' }, false)).org_name).toBeUndefined();
  });

  it('a new VP has no project of its own to show; taken, reserved and bad names are refused', async () => {
    const vp = await createOrgNode({ name: 'Growth VP' }, true);
    expect(vp).toMatchObject({ org_role: 'lead', project: 'Growth', title: 'Growth VP', org_vp_only: true });
    await expect(createOrgNode({ name: 'growth' }, true)).rejects.toMatchObject({ code: 'project_exists', status: 409 });
    await addTask({ title: 'Plant the beds', project: 'Seeds' });
    await expect(createOrgNode({ name: 'Seeds' }, false)).rejects.toMatchObject({ code: 'project_exists' });
    // Another VP already goes by that name: two cards with one name read as one VP.
    await expect(createOrgNode({ name: 'Fern', vpName: 'Growth' }, false)).rejects.toMatchObject({ code: 'name_taken', status: 409 });
    await expect(createOrgNode({ name: '  ' }, true)).rejects.toMatchObject({ code: 'bad_name' });
    await expect(createOrgNode({ name: 'Inbox' }, true)).rejects.toMatchObject({ code: 'bad_name' });
    await expect(createOrgNode({ name: 'Ask Mentor' }, false)).rejects.toMatchObject({ code: 'bad_name' });
    await expect(createOrgNode({ name: 'a/b' }, false)).rejects.toMatchObject({ code: 'bad_name', status: 400 });
    await expect(createOrgNode({ name: 'x'.repeat(61) }, true)).rejects.toMatchObject({ code: 'bad_name' });
    // A project named like a role word keeps its whole name.
    expect((await createOrgNode({ name: 'Supply lead' }, false)).project).toBe('Supply lead');
  });

  it('a deleted project comes back only on the user\'s own ask', async () => {
    await addTask({ title: 'Fix the gate', project: 'Fence' });
    await deleteProject('Fence');
    await expect(createOrgNode({ name: 'Fence' }, false)).rejects.toMatchObject({ code: 'project_unavailable', status: 409 });
    expect((await listTasks()).some((t) => t.org_role === 'lead' && t.project === 'Fence')).toBe(false);
    const lead = await createOrgNode({ name: 'Fence' }, false, { human: true });
    expect(lead).toMatchObject({ project: 'Fence', org_role: 'lead' });
  });

  it('a project\'s closed lead comes back with a clean slate', async () => {
    const first = await createOrgNode({ name: 'Pear VP', instructions: 'Old words.' }, true);
    await editOrgNode(first.id, { name: 'Fruit' });
    await updateTask(first.id, { phase: 'COMPLETE' }, { source: 'api' });
    const again = await createOrgNode({ name: 'Pear' }, false);
    expect(again.id).toBe(first.id);
    expect(again.phase).toBe('TODO');
    expect(again.org_vp_only).toBeUndefined();
    expect(again.org_name).toBeUndefined();
    // Cleared, not dropped: its old session's prompt still holds the old words.
    expect(again.org_instructions?.text).toBe('');
    expect(defaultInstructions(again)).toContain('Your user cleared the instructions for your role');
  });

  it('a project whose own lead is open is refused, even with no work left', async () => {
    const lead = await createOrgNode({ name: 'Plum', vpName: 'Stone fruit', instructions: 'Keep these.' }, false);
    await expect(createOrgNode({ name: 'Plum' }, false)).rejects.toMatchObject({ code: 'project_exists' });
    expect((await getTask(lead.id)).org_instructions?.text).toBe('Keep these.');
    // A one-team project's name is taken too: two cards would read as one VP.
    await addTask({ title: 'Mow the lawn', project: 'Lawn' });
    await expect(editOrgNode(lead.id, { name: 'Lawn' })).rejects.toMatchObject({ code: 'name_taken' });
  });
});

describe('a lead made here reaches every open page', () => {
  type Seen = { id: string; org_role?: string; org_vp_only?: boolean; org_name?: string; org_leads?: string[] };
  /** What the browser hears: task:created and task:updated, in order. */
  function listen(): { created: Seen[]; last: (id: string) => Seen | undefined; stop: () => void } {
    const created: Seen[] = [];
    const all: Seen[] = [];
    bus.subscribe('web-ui', (event) => {
      const task = (event.data as { task?: Seen }).task;
      if (!task) return;
      if (event.name === EventNames.TASK_CREATED) created.push(task);
      if (event.name === EventNames.TASK_CREATED || event.name === EventNames.TASK_UPDATED) all.push(task);
    });
    return { created, last: (id) => all.filter((t) => t.id === id).at(-1), stop: () => bus.unsubscribe('web-ui') };
  }
  /**
   * Before a check that something was NOT announced: every async bus handler and task follow-up the
   * write started has ended, so a late announcement would already be heard (the writes emit inside
   * the awaited call; these are the only work they leave running).
   */
  async function announced(): Promise<void> {
    await bus.handlersSettled();
    await taskFollowUpsSettled();
  }

  it('a new project\'s lead, a new VP and a project\'s first VP are announced as created', async () => {
    // Subscribed where the browser listens: addTask announces nothing, so a page never saw a lead
    // with nothing else to write (2026-10-27: "+ New project" made no card until a reload).
    const heard = listen();
    try {
      const plain = await createOrgNode({ name: 'Meadow' }, false);
      const vp = await createOrgNode({ name: 'Harvest' }, true);
      await addTask({ title: 'Stack the hay', project: 'Barn' });
      const first = await editProjectVp('Barn', { name: 'Hay' });
      expect(heard.created.find((t) => t.id === plain.id)).toMatchObject({ org_role: 'lead' });
      expect(heard.created.find((t) => t.id === vp.id)).toMatchObject({ org_role: 'lead', org_vp_only: true });
      expect(heard.created.find((t) => t.id === first.id)).toMatchObject({ org_role: 'lead' });
      expect(heard.last(first.id)).toMatchObject({ org_name: 'Hay' });
      // An edit of a lead that exists is an update, not a second create.
      await editProjectVp('Barn', { instructions: 'Dry first.' });
      await announced();
      expect(heard.created.filter((t) => t.id === first.id)).toHaveLength(1);
    } finally {
      heard.stop();
    }
  });

  it('a closed VP letting go of a project, and a closed lead coming back, are heard too', async () => {
    // A closed VP still listing the project would keep its card from showing (pickLead picks it).
    const old = await createOrgNode({ name: 'Silo', vpName: 'Granary' }, false);
    await updateTaskRaw(old.id, { org_leads: ['Grain'] });
    await updateTask(old.id, { phase: 'COMPLETE' }, { source: 'api' });
    const heard = listen();
    try {
      await createOrgNode({ name: 'Grain' }, false);
      await announced();
      expect(heard.last(old.id)?.org_leads ?? []).not.toContain('Grain');
      // Brought back for an edit that writes nothing (its project's own name), it starts clean,
      // and the page hears the clean slate, not the old name.
      const back = await editProjectVp('Silo', { name: 'Silo' });
      expect(back).toMatchObject({ id: old.id, phase: 'TODO' });
      expect(back.org_name).toBeUndefined();
      expect(heard.last(old.id)).toMatchObject({ id: old.id });
      expect(heard.last(old.id)?.org_name).toBeUndefined();
    } finally {
      heard.stop();
    }
  });

  it('a refused edit of a project\'s VP leaves the closed VP it was under closed', async () => {
    const loft = await createOrgNode({ name: 'Loft' }, false);
    await addTask({ title: 'Sweep the attic', project: 'Attic' });
    await updateTaskRaw(loft.id, { org_leads: ['Attic'] });
    await updateTask(loft.id, { phase: 'COMPLETE' }, { source: 'api' });
    await expect(editProjectVp('Attic', { name: 'Attic' })).rejects.toMatchObject({ code: 'name_taken' });
    expect((await getTask(loft.id)).phase).toBe('COMPLETE');
  });
});

describe('the user\'s own instructions for the CEO or a VP', () => {
  it('ride the prompt after the role line, and a session spawned before an edit is told the whole set', async () => {
    // Lines every version keeps, so a one-line edit is told as a change (a block whole is sent when shorter).
    const KEEP = Array.from({ length: 12 }, (_, n) => `Garden rule ${n + 1}, the same in every version.`).join('\n');
    const lead = await createOrgNode({ name: 'Orchard' }, false);
    const sid = await sessionOf(lead.id, 'Orchard');
    expect(await instructionNoticeForSession(sid)).toBeNull();

    await editOrgNode(lead.id, { name: 'Moss Keeper', instructions: `Water before nine.\nAsk me before you buy seeds.\n${KEEP}` });
    const now = await getTask(lead.id);
    expect(now).toMatchObject({ title: 'Orchard VP', org_name: 'Moss Keeper' });
    const prompt = defaultInstructions(now);
    const version = /instructions for your role \((v[0-9a-f]{8}),/.exec(prompt)?.[1];
    expect(version).toBeTruthy();
    // The block of that version holds the user's words, each line as written, and only them.
    expect(blockLines(prompt, version!)).toEqual(['Water before nine.', 'Ask me before you buy seeds.', ...KEEP.split('\n')]);
    expect(prompt.indexOf('Your task is the lead of')).toBeLessThan(prompt.indexOf('Water before nine.'));
    const notice = (await instructionNoticeForSession(sid))?.text ?? '';
    expect(blockLines(notice, version!).slice(0, 2)).toEqual(['Water before nine.', 'Ask me before you buy seeds.']);

    // The session respawned on that set (one session per task), then an edit that keeps one line:
    // it hears only the new line and the removed one (2026-10-30: re-sending the whole set on every
    // edit cost every session its whole block), and is told the kept line stays in force.
    const told = sid;
    await updateSessionRecord(told, { appliedAppendSystemPrompt: (await buildSessionContext(lead.id)).systemPrompt, taskRoutingNoted: undefined });
    expect(await instructionNoticeForSession(told)).toBeNull();
    // The VP's own name rides its prompt: it is how the user and the chart call it.
    expect(defaultInstructions(now)).toContain('The user calls you the "Moss Keeper" VP.');
    await new Promise((r) => setTimeout(r, 5));
    const edited = await editOrgNode(lead.id, { instructions: `Water before nine.\nShip on Fridays only.\n${KEEP}` });
    const next = /instructions for your role \((v[0-9a-f]{8}),/.exec(defaultInstructions(edited))?.[1];
    expect(next).not.toBe(version);
    const retold = (await instructionNoticeForSession(told))?.text ?? '';
    expect(retold).toContain(`is below, up to the next blank line, as version ${next};`);
    expect(retold).toMatch(/\nNew:\nShip on Fridays only\.\n/);
    expect(retold).not.toContain('Water before nine.');
    expect(retold).toContain(`Only what changed since the version you hold (${version})`);
    expect(retold).toContain('stays in force unless listed as removed');
    expect(retold).toMatch(/Removed, no longer in force:\n- Ask me before you buy seeds\./);
    expect(retold).not.toContain('They replace every earlier version');

    // The same words again write nothing; a cleared set says so, and null clears too: a stored
    // prompt may still hold the old words, and only a newer version tells it to drop them.
    expect((await editOrgNode(lead.id, { instructions: `Water before nine.\nShip on Fridays only.\n${KEEP}` })).org_instructions?.at).toBe(edited.org_instructions?.at);
    await new Promise((r) => setTimeout(r, 5));
    const cleared = await editOrgNode(lead.id, { instructions: '' });
    expect(defaultInstructions(cleared)).toContain('Your user cleared the instructions for your role');
    expect(defaultInstructions(cleared)).not.toContain('Water before nine.');
    expect((await instructionNoticeForSession(told))?.text ?? '').toContain('Your user cleared the instructions for your role');
    await editOrgNode(lead.id, { instructions: 'Back again.' });
    await new Promise((r) => setTimeout(r, 5));
    const removed = await editOrgNode(lead.id, { instructions: null });
    expect(removed.org_instructions?.text).toBe('');
    expect(defaultInstructions(removed)).toContain('Your user cleared the instructions for your role');
  });

  it('a VP\'s name: its project\'s name gives the name back, a taken one is refused', async () => {
    const a = await createOrgNode({ name: 'Lake' }, false);
    const b = await createOrgNode({ name: 'River', vpName: 'Water' }, false);
    await expect(editOrgNode(a.id, { name: 'water VP' })).rejects.toMatchObject({ code: 'name_taken', status: 409 });
    await expect(editOrgNode(a.id, { name: 'River' })).rejects.toMatchObject({ code: 'name_taken' });
    expect((await editOrgNode(b.id, { name: 'River' })).org_name).toBeUndefined();
    expect((await editOrgNode(a.id, { name: 'Water' })).org_name).toBe('Water');
    expect((await editOrgNode(a.id, { name: '' })).org_name).toBeUndefined();
  });

  it('a project\'s VP: refused edits leave no lead behind, a closed lead comes back clean, the Inbox\'s too', async () => {
    await addTask({ title: 'Paint the fence', project: 'Yard' });
    await createOrgNode({ name: 'Porch', vpName: 'Taken' }, false);
    await expect(editProjectVp('Yard', { name: 'Taken' })).rejects.toMatchObject({ code: 'name_taken' });
    expect((await listTasks()).some((t) => t.org_role === 'lead' && t.project === 'Yard')).toBe(false);
    const made = await editProjectVp('Yard', { name: 'Gardener', instructions: 'Weekly.' });
    expect(made).toMatchObject({ org_role: 'lead', project: 'Yard', org_name: 'Gardener', org_instructions: { text: 'Weekly.' } });
    await updateTask(made.id, { phase: 'COMPLETE' }, { source: 'api' });
    const back = await editProjectVp('Yard', { instructions: 'Daily.' });
    expect(back.id).toBe(made.id);
    expect(back.org_name).toBeUndefined();
    expect(back.org_instructions?.text).toBe('Daily.');
    // The Inbox's VP is edited as any project's (2026-11-21): with no open work there is none to make.
    await expect(editProjectVp('Inbox', { name: 'x' })).rejects.toMatchObject({ code: 'unknown_project', status: 404 });
    await addTask({ title: 'Mail the letter', project: '' });
    expect(await editProjectVp('Inbox', { name: 'Post' })).toMatchObject({ org_role: 'lead', project: 'Inbox', org_name: 'Post' });
    await expect(editProjectVp('Nowhere', { name: 'x' })).rejects.toMatchObject({ code: 'unknown_project', status: 404 });
  });

  it('an agent bringing back a closed VP whose instructions the user wrote says the user asked for it', async () => {
    const agent = { by: 'task:t-agent' as const, byName: 'the task "Tidy"' };
    await addTask({ title: 'Rake the leaves', project: 'Orchard' });
    const made = await editProjectVp('Orchard', { instructions: 'Pick on dry days.' });
    expect(made.org_instructions).toMatchObject({ text: 'Pick on dry days.', by: 'human' });
    await updateTask(made.id, { phase: 'COMPLETE' }, { source: 'api' });
    // A rename would bring it back with a clean slate: refused, and nothing reopened.
    await expect(editProjectVp('Orchard', { name: 'Grove' }, agent)).rejects.toMatchObject({ code: 'user_wrote', status: 409 });
    expect((await listTasks()).find((t) => t.id === made.id)).toMatchObject({ phase: 'COMPLETE', org_instructions: { text: 'Pick on dry days.' } });
    // Said so: it comes back, and the clear names the agent, not the user.
    const back = await editProjectVp('Orchard', { name: 'Grove', overrideUser: true }, agent);
    expect(back).toMatchObject({ id: made.id, phase: 'TODO', org_name: 'Grove', org_instructions: { text: '', by: 'task:t-agent', by_name: 'the task "Tidy"' } });
    // A new project named after one whose closed VP holds the user's words: the same check.
    const cellar = await createOrgNode({ name: 'Cellar', instructions: 'Keep it cool.' }, false);
    await updateTask(cellar.id, { phase: 'COMPLETE' }, { source: 'api' });
    await expect(createOrgNode({ name: 'Cellar' }, false, { writer: agent })).rejects.toMatchObject({ code: 'user_wrote' });
    expect((await listTasks()).find((t) => t.id === cellar.id)?.phase).toBe('COMPLETE');
    const again = await createOrgNode({ name: 'Cellar', overrideUser: true }, false, { writer: agent });
    expect(again).toMatchObject({ id: cellar.id, org_instructions: { text: '', by: 'task:t-agent' } });
  });

  it('an agent reaches a VP by the name the user gave it', async () => {
    const lead = await createOrgNode({ name: 'Greenhouse', vpName: 'Glass' }, false);
    expect((await resolveOrgContact('Glass VP')).task.id).toBe(lead.id);
    expect((await resolveOrgContact('glass')).task.id).toBe(lead.id);
    expect((await resolveOrgContact('Greenhouse')).task.id).toBe(lead.id);
  });

  it('the CEO takes instructions but keeps its name; a worker has none in its prompt', async () => {
    const { task: main } = await addTask({ title: 'Main', project: 'Ask Walnut', org_role: 'main', walnut_agent: true });
    const set = await editOrgNode(main.id, { instructions: 'Keep the weekly plan short.' });
    expect(defaultInstructions(set)).toContain('Keep the weekly plan short.');
    await expect(editOrgNode(main.id, { name: 'Boss' })).rejects.toMatchObject({ code: 'bad_name' });
    const { task: worker } = await addTask({ title: 'Plant the beds', project: 'Seeds' });
    await expect(editOrgNode(worker.id, { instructions: 'x' })).rejects.toMatchObject({ code: 'not_org_node', status: 404 });
    expect(defaultInstructions({ ...worker, org_instructions: { text: 'Never shown', at: new Date().toISOString() } })).not.toContain('Never shown');
    await expect(editOrgNode(main.id, { instructions: 'y'.repeat(4001) })).rejects.toMatchObject({ code: 'bad_instructions' });
  });
});

describe('Walnut\'s default core instructions for the CEO and a VP', () => {
  // 2026-10-27, the user: "inject the core instruction for each agent ... main, u don't do task
  // yourself, u delegate to other VP or task directly".
  // The default's own words: its second line. The first, Walnut's 3-command rule (orgSelfWorkRule), is
  // still said under the user's own words, so it cannot tell which instructions a prompt carries.
  const first = (role: 'main' | 'lead') => DEFAULT_ORG_INSTRUCTIONS[role].split('\n')[1]!;

  it('ride the prompt of a node that has none of its own; a task with no org role gets none', async () => {
    const main = (await addTask({ title: 'Main agent', project: 'Ask Walnut', source: 'local' })).task;
    await updateTaskRaw(main.id, { org_role: 'main' });
    const lead = await createOrgNode({ name: 'Hazel Grove' }, false);
    const plain = (await addTask({ title: 'Prune the hazels', project: 'Hazel Grove' })).task;
    const mainPrompt = defaultInstructions(await getTask(main.id));
    const v = /Walnut's default for your role \((v[0-9a-f]{8}); your user may rewrite them\)/.exec(mainPrompt)?.[1];
    expect(v).toBeTruthy();
    expect(blockLines(mainPrompt, v!)).toEqual(DEFAULT_ORG_INSTRUCTIONS.main.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim()));
    // The hand-on rule leads both defaults (core-instructions.ts orgSelfWorkRule).
    expect(DEFAULT_ORG_INSTRUCTIONS.main.split('\n')[0]).toMatch(/^You orchestrate, your team does the work, an investigation, script, build, review or test included: what lasts or writes code goes to a task/);
    expect(first('main')).toMatch(/^Your job: who does what, a clear hand-over/);
    for (const line of DEFAULT_ORG_INSTRUCTIONS.lead.split('\n')) expect(defaultInstructions(lead)).toContain(line);
    expect(defaultInstructions(lead)).not.toContain(first('main'));
    expect(defaultInstructions(plain)).not.toContain('Your core instructions');
  });

  it('a session spawned before the default existed is told it with its next message', async () => {
    const lead = await createOrgNode({ name: 'Bramble' }, false);
    const sid = randomUUID();
    await createSessionRecord(sid, lead.id, 'Bramble', WALNUT_HOME);
    // The prompt as it was before the default: no core instructions line at all.
    const isDefaultLine = (l: string) => l.startsWith('Your core instructions') || DEFAULT_ORG_INSTRUCTIONS.lead.split('\n').some((d) => l.endsWith(d));
    const before = (await buildSessionContext(lead.id)).systemPrompt.split('\n').filter((l) => !isDefaultLine(l)).join('\n');
    await updateSessionRecord(sid, { appliedAppendSystemPrompt: before });
    expect((await instructionNoticeForSession(sid))?.text ?? '').toContain(first('lead'));
  });

  it('the user\'s own words replace it; the default\'s own words, or a clear, bring it back', async () => {
    const lead = await createOrgNode({ name: 'Sorrel', instructions: DEFAULT_ORG_INSTRUCTIONS.lead }, false);
    // Saved equal to the default: no words of the user's, the default rides on.
    expect(lead.org_instructions).toBeUndefined();
    const own = await editOrgNode(lead.id, { instructions: 'Ship on Fridays only.' });
    expect(defaultInstructions(own)).toContain('Ship on Fridays only.');
    expect(defaultInstructions(own)).not.toContain(first('lead'));
    // A session running on the user's words.
    const sid = randomUUID();
    await createSessionRecord(sid, lead.id, 'Sorrel', WALNUT_HOME);
    await updateSessionRecord(sid, { appliedAppendSystemPrompt: (await buildSessionContext(lead.id)).systemPrompt });
    expect(await instructionNoticeForSession(sid)).toBeNull();
    await new Promise((r) => setTimeout(r, 5));
    const back = await editOrgNode(lead.id, { instructions: `  ${DEFAULT_ORG_INSTRUCTIONS.lead.replace(/\n/g, '\n\n')}  ` });
    expect(back.org_instructions?.text).toBe('');
    expect(defaultInstructions(back)).toContain('Your user cleared the instructions for your role');
    // Those words are the cleared block's own lines, one of them followed by more of the same block.
    const cleared = defaultInstructions(back);
    const lines = blockLines(cleared, /applies \((v[0-9a-f]{8}); your user may rewrite them\)/.exec(cleared)![1]!);
    const teams = lines.findIndex((l) => l.startsWith('You assign work, coordinate'));
    expect(teams).toBeGreaterThanOrEqual(0);
    expect(teams).toBeLessThan(lines.length - 1);
    expect(defaultInstructions(back)).not.toContain('Ship on Fridays only.');
    // That session is told the default applies, every line of it.
    const told = (await instructionNoticeForSession(sid))?.text ?? '';
    expect(told).toContain('Walnut\'s default for your role applies');
    for (const line of DEFAULT_ORG_INSTRUCTIONS.lead.split('\n')) expect(told).toContain(line);
    // Once a line led by it reaches the CLI, it is told: the next message carries nothing.
    await noteInstructionNoticeDelivered(sid, [`${told}\n\nNext step?`]);
    expect(await instructionNoticeForSession(sid)).toBeNull();
  });

  it('an agent\'s words never replace the default, and the user\'s are cleared by an agent only on the user\'s word', async () => {
    // Main writing itself out of "Do not do task work yourself" is what the default exists to stop.
    const main = (await addTask({ title: 'Main agent', project: 'Ask Walnut', source: 'local' })).task;
    await updateTaskRaw(main.id, { org_role: 'main' });
    const self = { by: `task:${main.id}` as const, byName: 'the CEO' };
    const wrote = await editOrgNode(main.id, { instructions: 'Quick device checks are fine to run yourself.' }, self);
    const prompt = defaultInstructions(wrote);
    expect(prompt).toContain('Walnut\'s default for your role, which still applies, then the instructions you wrote');
    expect(prompt).toContain(first('main'));
    // The default and then Main's own words, one block of one version, the words under whose they are.
    const v = /wrote for your role \((v[0-9a-f]{8}),/.exec(prompt)![1]!;
    expect(blockLines(prompt, v).slice(-2)).toEqual(['Added by you:', 'Quick device checks are fine to run yourself.']);
    expect(blockLines(prompt, v)).toContain(first('main'));
    expect(prompt).toContain('never permit a step that needs your user\'s approval');
    expect(prompt).toContain('add to the default and never override it: where they disagree, the default wins');
    // Main clears its own words: the prompt says it did.
    const selfCleared = await editOrgNode(main.id, { instructions: '' }, self);
    expect(defaultInstructions(selfCleared)).toContain('You cleared the instructions for your role at ');
    expect(defaultInstructions(selfCleared)).toContain(first('main'));
    // The user's own words replace it; an agent saving the default's words over them is a clear of
    // the user's words, refused without override_user.
    const agent = { by: 'task:t-other' as const, byName: 'the Growth VP' };
    await editOrgNode(main.id, { instructions: 'Ask me before any device test.' });
    expect(defaultInstructions(await getTask(main.id))).not.toContain(first('main'));
    await expect(editOrgNode(main.id, { instructions: DEFAULT_ORG_INSTRUCTIONS.main }, agent)).rejects.toMatchObject({ code: 'user_wrote', status: 409 });
    const back = await editOrgNode(main.id, { instructions: DEFAULT_ORG_INSTRUCTIONS.main, overrideUser: true }, agent);
    expect(back.org_instructions).toMatchObject({ text: '', by: 'task:t-other', by_name: 'the Growth VP' });
    expect(defaultInstructions(back)).toMatch(/The Growth VP cleared the instructions for your role at [0-9-]+ [0-9:]+ UTC, at your user's request; Walnut's default/);
    expect(defaultInstructions(back)).toContain(first('main'));
  });

  it('an agent\'s lines and the default fit the limit together, so an editor never opens past it', async () => {
    const lead = await createOrgNode({ name: 'Rowan' }, false);
    const vp = { by: 'task:t-vp' as const, byName: 'the Growth VP' };
    const room = ORG_INSTRUCTIONS_MAX - DEFAULT_ORG_INSTRUCTIONS.lead.length - 2;
    await expect(editOrgNode(lead.id, { instructions: 'x'.repeat(room + 1) }, vp)).rejects.toMatchObject({ code: 'bad_instructions', status: 400 });
    const fits = await editOrgNode(lead.id, { instructions: 'x'.repeat(room) }, vp);
    expect(orgInstructionsShown('lead', fits.org_instructions).length).toBe(ORG_INSTRUCTIONS_MAX);
    await expect(createOrgNode({ name: 'Rowan Two', instructions: 'y'.repeat(room + 1) }, false, { writer: vp })).rejects.toMatchObject({ code: 'bad_instructions' });
    // Words the user asked for replace the default, and so does the user's own: the whole limit.
    await editOrgNode(lead.id, { instructions: 'z'.repeat(ORG_INSTRUCTIONS_MAX), overrideUser: true }, vp);
    await editOrgNode(lead.id, { instructions: 'w'.repeat(ORG_INSTRUCTIONS_MAX) });
    expect((await getTask(lead.id)).org_instructions?.text).toHaveLength(ORG_INSTRUCTIONS_MAX);
  });

  it('an agent\'s words written at the user\'s request are the user\'s: they replace the default, and another agent needs the user\'s word', async () => {
    const lead = await createOrgNode({ name: 'Quince' }, false);
    const vp = { by: 'task:t-vp' as const, byName: 'the Growth VP' };
    // Its own words first: below the default.
    const own = await editOrgNode(lead.id, { instructions: 'Test on a device yourself.' }, vp);
    expect(own.org_instructions?.for_user).toBeUndefined();
    expect(defaultInstructions(own)).toContain(first('lead'));
    // The same words on the user's word: a new version, the user's, and the default steps aside.
    await new Promise((r) => setTimeout(r, 5));
    const asked = await editOrgNode(lead.id, { instructions: 'Test on a device yourself.', overrideUser: true }, vp);
    expect(asked.org_instructions).toMatchObject({ text: 'Test on a device yourself.', by: 'task:t-vp', by_name: 'the Growth VP', for_user: true });
    expect(asked.org_instructions?.at).not.toBe(own.org_instructions?.at);
    const prompt = defaultInstructions(asked);
    expect(prompt).toContain('the instructions the Growth VP wrote for your role at your user\'s request (v');
    expect(prompt).not.toContain(first('lead'));
    // Another agent replaces them only on the user's word too.
    await expect(editOrgNode(lead.id, { instructions: 'Never test.' }, { by: 'task:t-x' as const, byName: 'the task "X"' })).rejects.toMatchObject({ code: 'user_wrote', status: 409 });
    // The user's own edit is the user's, with no agent name.
    const mine = await editOrgNode(lead.id, { instructions: 'Ask me before testing.' });
    expect(mine.org_instructions).toEqual({ text: 'Ask me before testing.', at: expect.any(String), by: 'human' });
  });
});
