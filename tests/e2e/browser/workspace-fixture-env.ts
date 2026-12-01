// Turns the task-workspace fixture on before the main config reads the environment
// (tests/e2e/workspace-fixture.config.ts imports this first, and ES modules run in import order).
process.env.PW_WORKSPACE_FIXTURE = '1'
// Its own port keeps the plugin it adds away from other specs' fixture; macOS refuses a run off
// :3457, around the lease that queues runs there (pw-gate), so the Mac keeps :3457 (2026-12-01).
if (process.platform !== 'darwin') process.env.PW_TEST_PORT ??= '3516'
