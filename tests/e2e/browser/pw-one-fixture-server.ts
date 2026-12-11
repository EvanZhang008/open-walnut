/**
 * Imported first by a config of one worker that builds on the browser suite's playwright.config.ts
 * (the demos, agent-text.config.ts): that config then starts one fixture server, not one per worker
 * slot of the suite's own worker count (pw-fixture-servers.ts).
 */
process.env.PW_FIXTURE_SERVERS = '1'
