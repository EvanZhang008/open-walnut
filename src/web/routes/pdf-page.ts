/**
 * A PDF for an iPhone app whose file viewer has no PDF of its own.
 *
 * App builds that do not say `opensAnyFile` on GET /api/v1/files/locate show
 * images, media, HTML and text, and answer anything else "Can't show this
 * file". Their HTML preview is a web view, which draws a PDF by itself, and it
 * is chosen by the path's ending alone. So for such a build the lookup names a
 * found PDF `<file>.pdf.view.html`, and the raw read of that name serves the PDF.
 *
 * An app update takes days to reach every phone and this reaches them at once.
 * Newer builds send `opensAnyFile` and get the file's own path.
 */

const PAGE_ENDING = '.view.html'
const PDF = /\.pdf$/i

/** The lookup's answer for a build with no PDF viewer: a found PDF as a page. */
export function asPdfPage<T extends { path: string; found: boolean }>(located: T): T {
  return located.found && PDF.test(located.path) ? { ...located, path: located.path + PAGE_ENDING } : located
}

/** The file a raw read names: the PDF behind a page name, else the path as given. */
export function fileOfPdfPage<T>(filePath: T): T | string {
  if (typeof filePath !== 'string' || !filePath.endsWith(PAGE_ENDING)) return filePath
  const file = filePath.slice(0, -PAGE_ENDING.length)
  return PDF.test(file) ? file : filePath
}
