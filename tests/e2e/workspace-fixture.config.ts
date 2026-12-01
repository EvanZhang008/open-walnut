/**
 * The main config with the task-workspace fixture on (PW_WORKSPACE_FIXTURE=1, on port 3516 off macOS
 * unless PW_TEST_PORT says otherwise), for a runner that passes no environment of its own: the Mac's
 * WebKit queue, where the desktop app's engine runs (2026-12-01: the project-first-start specs
 * skipped every test there without it).
 *
 *   walnut-dev webkit --mac --worktree --config tests/e2e/workspace-fixture.config.ts \
 *     tests/e2e/browser/project-first-start.spec.ts
 *
 * No testMatch of its own: the main config's projects and spec lists stay as they are. Its paths
 * are the repo root's: Playwright reads a config's relative paths from the config's own folder.
 * It lives outside tests/e2e/browser/ because every config there is a side config that owns its
 * specs by a testMatch the main config leaves out (browser-spec-ratchets); this one owns none.
 */
import path from 'node:path'
import './browser/workspace-fixture-env.js'
import config from '../../playwright.config.js'

const root = path.resolve(import.meta.dirname, '../..')
const server = Array.isArray(config.webServer) ? config.webServer[0]! : config.webServer!

export default {
  ...config,
  testDir: path.join(root, 'tests/e2e/browser'),
  webServer: { ...server, cwd: root },
}
