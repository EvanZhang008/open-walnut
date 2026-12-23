/**
 * `open-walnut://` links, with the rules and the page script of desktop/AppLink.swift: this app never
 * acts on a link, it hands it to the console (`window.__walnutDesktop.openLink`), which decides what
 * it means. No Electron in here, so tests/desktop/electron-shell-rules.test.ts runs it.
 */
export const LINK_SCHEME = 'open-walnut'
const MAX_LENGTH = 4096

export function acceptsLink(url: string): boolean {
  if (url.length > MAX_LENGTH) return false
  try { encodeURIComponent(url); return new URL(url).protocol === `${LINK_SCHEME}:` } catch { return false }
}

/** Answers `taken` or `refused` by the page, or `fragment`: a page without the call reads its address. */
export function linkScript(url: string): string {
  return `(() => {
    const bridge = window.__walnutDesktop
    if (bridge && typeof bridge.openLink === 'function') return bridge.openLink(${JSON.stringify(url)}) === true ? 'taken' : 'refused'
    window.location.hash = ${JSON.stringify(`#open-link=${encodeURIComponent(url)}`)}
    return 'fragment'
  })()`
}

type Fields = Record<string, unknown>

/** Links wait here until the console's page has loaded, and again while another one loads. */
export class LinkQueue {
  private waiting: string[] = []
  private loaded = false

  constructor(private readonly run: (script: string) => Promise<unknown>, private readonly log: (event: string, fields: Fields) => void) {}

  add(url: string): boolean {
    if (!acceptsLink(url)) return false
    this.log('app_link_received', { action: new URL(url).hostname })
    this.waiting.push(url)
    this.deliver()
    return true
  }

  pageLoaded(): void { this.loaded = true; this.deliver() }
  pageLeft(): void { this.loaded = false }

  private deliver(): void {
    if (!this.loaded) return
    for (const url of this.waiting.splice(0)) {
      const action = new URL(url).hostname
      void this.run(linkScript(url)).then((via) => this.log('app_link_delivered', { action, via }), (err: Error) => this.log('app_link_delivered', { action, error: err.message }))
    }
  }
}
