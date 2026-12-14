/**
 * The forced-layout guard of a page switch, Home > Org and Org > Home, in the engine of the project
 * that runs it (CI's: Chromium; PW_WEBKIT=1 --project webkit for WebKit). What it counts and why:
 * tests/e2e/browser/home-to-org-commit-reads.ts.
 */
import { defineCommitReadsTest } from './home-to-org-commit-reads'

defineCommitReadsTest()
