/**
 * Every machine's monospace font gets one width a letter. In a narrow one (0.5 em) a long code line fits the
 * column: no scrollbar comes, and the block rightly shows no Wrap button.
 * No tests in this file (Playwright refuses a test() call from an imported module).
 */
import type { Page } from '@playwright/test';

/** Call it before the page loads; it holds through a reload. */
export async function sameMonoWidth(page: Page): Promise<void> {
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = '.session-history .markdown-body pre, .session-history .markdown-body pre code { letter-spacing: calc(0.6em - 1ch); }';
      document.head.append(style);
    });
  });
}
