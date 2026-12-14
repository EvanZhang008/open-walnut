/**
 * Imported by agent-text.config.ts before the suite's playwright.config.ts: its specs run on the
 * production build the user runs (dist/web/static), so the suite's own test build
 * (test-spa.ts) is neither made nor used for them.
 */
import path from 'node:path'

process.env.PW_BUILT_SPA = '1'
process.env.WALNUT_WEB_STATIC_DIR = path.join(path.resolve(import.meta.dirname, '../../..'), 'dist/web/static')
