/** Where a thread's work sits in the org (src/core/org/thread-where.ts): the levels the Threads filter offers. */
import { describe, expect, it } from 'vitest';
import { orgPlaces, type FollowTask } from '../../../src/core/org/thread-follow.js';
import { whereOf, wheresOf } from '../../../src/core/org/thread-where.js';

const task = (id: string, over: Partial<FollowTask> = {}): FollowTask => ({ id, title: id, phase: 'IN_PROGRESS', status: 'in_progress', created_at: '2026-01-01T00:00:00.000Z', ...over } as FollowTask);
const all = [
  task('main', { org_role: 'main' }),
  task('vp', { org_role: 'lead', project: 'House', org_leads: ['Kitchen'], org_name: 'Home' }),
  task('lead', { org_role: 'lead', project: 'Garden' }),
  task('cabinets', { project: 'Kitchen', parent_task_id: 'vp' }),
  task('doors', { project: 'Kitchen', parent_task_id: 'cabinets' }),
  task('hinges', { project: 'Kitchen', parent_task_id: 'doors', phase: 'COMPLETE' }),
  task('herbs', { project: 'Garden' }),
  task('loop-a', { project: 'Garden', parent_task_id: 'loop-b' }),
  task('loop-b', { project: 'Garden', parent_task_id: 'loop-a' }),
  task('note', {}),
];
const p = orgPlaces(all);
const of = (id: string) => whereOf(p.byId.get(id)!, p);
const vp = { id: 'vp', title: 'Home VP' };

describe('where the work of a thread sits', () => {
  it('names the VP, the project and the top task of the team, at any depth and for finished work', () => {
    expect(of('hinges')).toEqual({ project: 'Kitchen', vp, leader: { id: 'cabinets', title: 'cabinets' } });
    expect(of('cabinets')).toEqual({ project: 'Kitchen', vp, leader: { id: 'cabinets', title: 'cabinets' } });
  });
  it('a project under no VP names none, and a task of no project is in the Inbox', () => {
    expect(of('herbs')).toEqual({ project: 'Garden', leader: { id: 'herbs', title: 'herbs' } });
    expect(of('note')).toEqual({ project: '', leader: { id: 'note', title: 'note' } });
  });
  it('an Org node is no leader of itself: a VP is its own level, a lead its project, Main nothing', () => {
    expect(of('vp')).toEqual({ vp });
    expect(of('lead')).toEqual({ project: 'Garden' });
    expect(of('main')).toEqual({});
  });
  it('ends on parents that name each other', () => {
    expect(of('loop-a').project).toBe('Garden');
  });
  it('reads a thread from below by its owner, an own thread by the tasks it names, and leaves out a task it cannot read', () => {
    const got = wheresOf([{ owner: { task_id: 'doors' }, tasks: ['herbs'] }, { tasks: ['cabinets', 'gone'] }, {}], p);
    expect(Object.keys(got).sort()).toEqual(['cabinets', 'doors']);
  });
});
