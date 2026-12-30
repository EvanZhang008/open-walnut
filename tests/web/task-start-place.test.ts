/**
 * Where the console starts a new session of a task (web/src/components/workspaces/workspace-text.ts
 * taskStartPlace): the ▶ on a row, and the drafts bound to a task (MainPage). 2026-12-19: a task
 * moved to another host recorded its new folder there (Task.cwd_place), but the ▶ sent the folder
 * with no host, so the server read it on this machine.
 */
import { describe, expect, it } from 'vitest'
import { taskStartPlace } from '../../web/src/components/workspaces/workspace-text'
import type { TaskWorkspace } from '../../src/core/workspaces/types'

const ws: TaskWorkspace = { provider: 'git-worktree', host: 'cloud', anchor: '/srv/marina', root: '/srv/ws/marina-x', cwd: '/srv/ws/marina-x', repos: [], state: 'ready' }

describe('taskStartPlace', () => {
  it('a folder recorded on another host starts there', () => {
    expect(taskStartPlace({ cwd: '/srv/marina', cwd_place: { host: 'cloud', cwd: '/srv/marina' } })).toEqual({ cwd: '/srv/marina', host: 'cloud' })
  })

  it('this machine, and an older row with no host, send none (the server reads it here, as before)', () => {
    expect(taskStartPlace({ cwd: '/w/marina', cwd_place: { host: '__local__', cwd: '/w/marina' } })).toEqual({ cwd: '/w/marina', host: null })
    expect(taskStartPlace({ cwd: '/w/marina' })).toEqual({ cwd: '/w/marina', host: null })
  })

  it('a host recorded for another folder is not this folder\'s: none is sent (an older Walnut changed the folder)', () => {
    expect(taskStartPlace({ cwd: '/w/marina', cwd_place: { host: 'cloud', cwd: '/srv/marina' } })).toEqual({ cwd: '/w/marina', host: null })
    // A trailing slash is the same folder.
    expect(taskStartPlace({ cwd: '/srv/marina/', cwd_place: { host: 'cloud', cwd: '/srv/marina' } })).toEqual({ cwd: '/srv/marina/', host: 'cloud' })
  })

  it('a recorded host is sent whatever this page knows of the hosts: the server decides, never this machine in its place', () => {
    // 2026-12-19 review: the page's cached host list can lack a host (added after the page loaded,
    // a twin row, an older server's empty list); sending no host then started a remote folder here,
    // silently in a same-named old folder. The server's host gate refuses a removed host instead.
    expect(taskStartPlace.length).toBe(1)
    expect(taskStartPlace({ cwd: '/srv/marina', cwd_place: { host: 'host-added-later', cwd: '/srv/marina' } })).toEqual({ cwd: '/srv/marina', host: 'host-added-later' })
  })

  it('a workspace the task can start in wins, on its own host', () => {
    expect(taskStartPlace({ cwd: '/w/marina', cwd_place: { host: '__local__', cwd: '/w/marina' }, workspace: ws })).toEqual({ cwd: '/srv/ws/marina-x', host: 'cloud' })
    expect(taskStartPlace({ workspace: { ...ws, host: '__local__' } })).toEqual({ cwd: '/srv/ws/marina-x', host: null })
  })

  it('a workspace the task left, or one not ready, gives way to the folder', () => {
    const left = { ...ws, left: { to_host: 'cloud', at: '2026-12-19T00:00:00.000Z' } } as TaskWorkspace
    expect(taskStartPlace({ cwd: '/srv/tasks/t1/marina', cwd_place: { host: 'cloud', cwd: '/srv/tasks/t1/marina' }, workspace: left })).toEqual({ cwd: '/srv/tasks/t1/marina', host: 'cloud' })
    expect(taskStartPlace({ cwd: '/w/marina', workspace: { ...ws, state: 'creating' } })).toEqual({ cwd: '/w/marina', host: null })
  })

  it('the place an earlier start named and did not get wins over the recorded folder', () => {
    expect(taskStartPlace({ cwd: '/w/marina', cwd_place: { host: '__local__', cwd: '/w/marina' }, start_host: { host: 'cloud', cwd: '/srv/pier' } })).toEqual({ cwd: '/srv/pier', host: 'cloud' })
    expect(taskStartPlace({ start_host: { host: 'cloud' } })).toEqual({ host: null })
    // A host named with no folder never takes a folder of another machine.
    expect(taskStartPlace({ cwd: '/w/marina', cwd_place: { host: '__local__', cwd: '/w/marina' }, start_host: { host: 'cloud' } })).toEqual({ host: 'cloud' })
    expect(taskStartPlace({ cwd: '/srv/marina', cwd_place: { host: 'cloud', cwd: '/srv/marina' }, start_host: { host: 'cloud' } })).toEqual({ cwd: '/srv/marina', host: 'cloud' })
  })

  it('no folder: nothing to start in', () => {
    expect(taskStartPlace({})).toEqual({ host: null })
  })
})
