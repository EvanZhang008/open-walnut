/**
 * The forced-layout guard of a page switch, Home > Org and Org > Home, in the engine of the project
 * that runs it (CI's: Chromium). What it counts and why: tests/e2e/browser/home-to-org-commit-reads.ts.
 * Its WebKit twin, home-to-org-commit-reads.webkit.spec.ts, runs in WebKit in every project.
 */
import { defineCommitReadsTest } from './home-to-org-commit-reads'

defineCommitReadsTest()
