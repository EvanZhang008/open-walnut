/**
 * The other checkouts a default git workspace may start from (fresh-siblings.ts). 2026-12-21: a
 * Mac task's workspace came from a stale clone while the Mac's own checkout, where 27 earlier
 * workspaces had been made from, was never offered to the host.
 */
import { describe, it, expect } from 'vitest'
import { freshSiblings, MAX_FRESH_SIBLINGS } from '../../src/core/workspaces/fresh-siblings.js'
import type { Task } from '../../src/core/types.js'

const ws = (host: string, source_repo: string | undefined, updated_at: string) =>
  ({ workspace: { provider: 'git-worktree', host, anchor: '/x', repos: [], state: 'ready', source_repo, updated_at, created_at: updated_at } }) as unknown as Pick<Task, 'workspace'>

describe('freshSiblings', () => {
  it('the incident: the repositories earlier workspaces on this host came from are offered, newest first', () => {
    const tasks = [
      ws('__local__', '/Users/u/work/old-clone', '2026-12-21T00:33:59Z'),
      ws('__local__', '/Users/u/code/walnut', '2026-12-19T08:58:42Z'),
      ws('__local__', '/Users/u/code/walnut', '2026-12-01T00:00:00Z'),
      ws('__local__', '/Users/u/.cache/demo/demo-repo', '2026-11-19T00:00:00Z'),
      ws('devbox', '/srv/dev/marina', '2026-12-21T00:45:50Z'),
      ws('__local__', undefined, '2026-12-20T00:00:00Z'),
    ]
    expect(freshSiblings({ host: '__local__', anchor: '/Users/u/work/old-clone', tasks })).toEqual(['/Users/u/code/walnut', '/Users/u/.cache/demo/demo-repo'])
  })
  it('the project\'s folder comes first, only on its own host', () => {
    const projectMeta = { default_cwd: '/srv/dev/marina', default_host: 'devbox' }
    expect(freshSiblings({ host: 'devbox', anchor: '/a', tasks: [], projectMeta })).toEqual(['/srv/dev/marina'])
    expect(freshSiblings({ host: '__local__', anchor: '/a', tasks: [], projectMeta })).toEqual([])
    expect(freshSiblings({ host: 'local', anchor: '/a', tasks: [], projectMeta: { default_cwd: '/m/repo' } })).toEqual(['/m/repo'])
  })
  it('known checkouts come last; task directories, the anchor, relative paths and repeats never', () => {
    const out = freshSiblings({
      host: '__local__', anchor: '/r/a/', tasks: [],
      knownCheckouts: ['/r/a', '/Users/u/.local/state/open-walnut/tasks/t1/repo', 'rel/x', '/r/b/', '/r/b', '~/c'],
    })
    expect(out).toEqual(['/r/b', '~/c'])
  })
  it('a remake offers the repository its removed workspace was made in first', () => {
    const tasks = [ws('__local__', '/r/newer', '2026-12-21T00:00:00Z')]
    expect(freshSiblings({ host: '__local__', anchor: '/r/a', prior: '/r/b', tasks, knownCheckouts: ['/r/b'] })).toEqual(['/r/b', '/r/newer'])
  })
  it('at most a bounded number go to the host', () => {
    const knownCheckouts = Array.from({ length: 30 }, (_, i) => `/r/${i}`)
    expect(freshSiblings({ host: '__local__', anchor: '/a', tasks: [], knownCheckouts })).toHaveLength(MAX_FRESH_SIBLINGS)
  })
})
