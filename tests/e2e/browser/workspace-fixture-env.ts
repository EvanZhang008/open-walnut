// Turns the task-workspace fixture on before the main config reads the environment
// (workspace-fixture.config.ts imports this first, and ES modules run in import order).
process.env.PW_WORKSPACE_FIXTURE = '1'
process.env.PW_TEST_PORT ??= '3516'
