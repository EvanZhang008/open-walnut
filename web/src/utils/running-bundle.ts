/**
 * The entry bundle a document runs, read off its own <script> tag (`assets/index-<id>.js`): the same
 * id the server reads off the index.html it serves (src/web/static-mirror.ts bundleIdInHtml). The
 * stale-tab check compares the two, and the socket names it (`/ws?bundle=`) so the server's health
 * can say how many windows still run an older one. Null in dev (vite serves no hashed entry) and
 * where there is no document to read (a worker, a test's bare window).
 */
export function runningBundleId(doc: Pick<Document, 'scripts'> | undefined = typeof document === 'undefined' ? undefined : document): string | null {
  const scripts = doc?.scripts;
  if (!scripts) return null;
  for (const s of Array.from(scripts)) {
    const m = /assets\/index-([A-Za-z0-9_-]+)\.js/.exec(s.src ?? '');
    if (m) return m[1];
  }
  return null;
}
