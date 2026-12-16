/**
 * The browser's extension API, the same in Chrome and Firefox: Firefox has `browser` with
 * promises, Chrome (MV3) has `chrome`, whose calls return promises too. Only the calls this
 * extension makes are typed, loosely.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

export interface Tab { id?: number; url?: string; title?: string; windowId?: number; active?: boolean; status?: string; discarded?: boolean; width?: number; height?: number; mutedInfo?: { muted?: boolean } }
export interface Win { id?: number; tabs?: Tab[]; state?: string; focused?: boolean; width?: number; height?: number; type?: string }
export interface Sender { tab?: Tab; frameId?: number; url?: string; origin?: string; id?: string }

interface Event<F> { addListener(f: F): void; removeListener(f: F): void }

export interface ExtApi {
  runtime: {
    id: string
    getURL(path: string): string
    sendMessage(msg: unknown): Promise<any>
    onMessage: Event<(msg: any, sender: Sender, sendResponse: (r: unknown) => void) => boolean | void | Promise<unknown>>
    onInstalled: Event<(d: { reason: string }) => void>
    onStartup?: Event<() => void>
    getPlatformInfo(): Promise<unknown>
    openOptionsPage?(): Promise<void>
    getManifest(): { version: string; name: string; version_name?: string }
    reload?(): void
  }
  storage: {
    local: StorageArea
    session: StorageArea & { setAccessLevel?(o: { accessLevel: string }): Promise<void> }
    onChanged: Event<(changes: Record<string, { newValue?: unknown; oldValue?: unknown }>, area: string) => void>
  }
  tabs: {
    query(q: { status?: string; active?: boolean; currentWindow?: boolean; lastFocusedWindow?: boolean; windowId?: number; url?: string | string[] }): Promise<Tab[]>
    get(tabId: number): Promise<Tab>
    sendMessage(tabId: number, msg: unknown, opts?: { frameId?: number }): Promise<any>
    create(o: { url: string; active?: boolean; windowId?: number }): Promise<Tab>
    update(tabId: number, o: { active?: boolean; url?: string; muted?: boolean }): Promise<Tab>
    remove(tabId: number): Promise<void>
    goBack(tabId: number): Promise<void>
    reload(tabId: number): Promise<void>
    captureVisibleTab(windowId: number, o: { format: 'jpeg' | 'png'; quality?: number }): Promise<string>
    onRemoved: Event<(tabId: number) => void>
    onUpdated: Event<(tabId: number, change: { status?: string; url?: string; title?: string }, tab: Tab) => void>
    onActivated: Event<(info: { tabId: number; windowId: number }) => void>
  }
  windows: {
    create(o: { url: string; type?: string; width?: number; height?: number; focused?: boolean; state?: 'minimized' }): Promise<Win>
    get(id: number, o?: { populate?: boolean }): Promise<Win>
    getCurrent(): Promise<Win>
    /** focused only for the person's own click (background.ts openWalnutTab); agent code sets a size alone (agent-window.ts resizeAgentWindow). */
    update?(windowId: number, o: { focused?: boolean; width?: number; height?: number; state?: 'normal' | 'minimized' }): Promise<Win>
    onRemoved: Event<(windowId: number) => void>
    onFocusChanged?: Event<(windowId: number) => void>
  }
  permissions: {
    request(p: { origins?: string[]; permissions?: string[] }): Promise<boolean>
    contains(p: { origins?: string[]; permissions?: string[] }): Promise<boolean>
    onRemoved?: Event<(p: { origins?: string[]; permissions?: string[] }) => void>
  }
  /** Putting the content script into a tab that has none (page-reach.ts). */
  scripting?: { executeScript(o: { target: { tabId: number; allFrames?: boolean; frameIds?: number[] }; files: string[] }): Promise<unknown[]> }
  /** getSelf needs no permission. */
  management?: { getSelf?(): Promise<{ installType?: string }> }
  alarms: { create(name: string, o: { periodInMinutes?: number; delayInMinutes?: number }): Promise<void> | void; clear?(name: string): Promise<boolean>; onAlarm: Event<(a: { name: string }) => void> }
  action: { openPopup?(): Promise<void>; setPopup?(o: { popup: string }): Promise<void>; setBadgeText(o: { text: string; tabId?: number }): Promise<void>; getBadgeText?(o: { tabId?: number }): Promise<string>; setBadgeBackgroundColor(o: { color: string; tabId?: number }): Promise<void> }
  /** The computer's idle and lock state (the auto-lock); needs the `idle` permission. */
  idle?: { setDetectionInterval(seconds: number): void; onStateChanged: Event<(state: 'active' | 'idle' | 'locked') => void> }
  commands?: { onCommand: Event<(name: string, tab?: Tab) => void> }
  contextMenus?: {
    create(o: { id: string; title: string; contexts: string[] }, cb?: () => void): void
    removeAll(): Promise<void> | void
    onClicked: Event<(info: { menuItemId: string | number; selectionText?: string; pageUrl?: string; frameId?: number; frameUrl?: string }, tab?: Tab) => void>
  }
  /** Chrome's side panel. */
  sidePanel?: { open(o: { windowId?: number; tabId?: number }): Promise<void> }
  /** Firefox's sidebar. */
  sidebarAction?: { open(): Promise<void> }
}

interface StorageArea {
  get(keys: string | string[] | null): Promise<Record<string, any>>
  set(items: Record<string, unknown>): Promise<void>
  remove(keys: string | string[]): Promise<void>
}

const g = globalThis as any
export const ext: ExtApi = (g.browser ?? g.chrome) as ExtApi
export const isFirefox = typeof g.browser !== 'undefined' && typeof g.browser.runtime?.getBrowserInfo === 'function'
/** Safari: its pages live under safari-web-extension:// (it has no getBrowserInfo, so it is not Firefox). */
export const isSafari = !isFirefox && /^safari-web-extension:/.test(String(g.browser?.runtime?.getURL?.('') ?? ''))
/** Chrome and the browsers built on it (Edge, Brave, Arc): the only ones that give an extension the debugger, tab groups and offscreen pages. */
export const isChrome = !isFirefox && !isSafari
/** The browser's name as Walnut lists it (POST /browser/poll). */
export const browserName: 'chrome' | 'firefox' | 'safari' = isFirefox ? 'firefox' : isSafari ? 'safari' : 'chrome'

/** Messages the background answers. Every reply is `{ ok: true, ... }` or `{ ok: false, error, code? }`. */
export async function ask<T = Record<string, unknown>>(msg: { type: string; [k: string]: unknown }): Promise<T & { ok: boolean; error?: string; code?: string }> {
  try {
    const r = await ext.runtime.sendMessage(msg)
    return (r ?? { ok: false, error: 'No answer from the Walnut extension.' }) as T & { ok: boolean; error?: string; code?: string }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) } as T & { ok: boolean; error?: string }
  }
}
