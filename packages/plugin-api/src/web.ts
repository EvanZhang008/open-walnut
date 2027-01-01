export type * from './shared.js'
export type * from './content-actions.js'

import type { ContentActionsService, ContentActionsViewProps } from './content-actions.js'
import type { ComponentType, ReactNode, RefObject } from 'react'
import type { AiService, Disposable, PluginLogger, TaskPhase, TaskPriority } from './shared.js'
import type { AppStatePublishOptions, EventApi, OpsService, PluginFetchInit, PluginFetchResponse } from './server.js'

export type PluginComponent<Props = Record<string, never>> = ComponentType<Props>
/**
 * What the App's row shows beside its title. A number is a COUNT and draws red, like
 * unread mail. `{ text }` is a short status that is not a count (a countdown, a mode)
 * and draws muted, so a "25" for minutes left never reads as 25 things to deal with.
 * Text is 1 to 6 characters.
 */
export type AppBadge = number | 'dot' | null | { text: string }

export interface AppProps {
  basePath: string
  subpath: string
  search: string
  navigate(path: string, options?: { replace?: boolean }): void
}

/**
 * Where the App's entry point lives. The route, the deep links and the Command
 * Palette entry are identical either way; only the row a human clicks moves.
 *
 * `'settings'` is for an App that is a place you visit occasionally rather than a
 * daily surface: it gets no Sidebar entry and is opened from the Apps page (and the
 * Command Palette). The name is historic: such Apps once had a row in Settings, which
 * lists no plugin and no App now. The
 * Sidebar is a small, expensive space, and an App that does not need to be one click
 * away should not spend it.
 */
export type AppPlacement = 'sidebar' | 'settings'

/**
 * What your App's session pane gets: the App drawn beside one session's chat, in the split
 * the session panel uses for Files and Terminal. The person opens it from the session's ⋮
 * menu (Open); Walnut keeps which App and which document were open with the panel's view,
 * so the pane comes back after a reload, a plugin reload or a restart.
 */
export interface SessionAppProps {
  sessionId: string
  /** The session's task, when it has one. */
  taskId?: string
  /** The session's working directory, once known. */
  cwd?: string
  /** The host the session runs on (absent: this computer). */
  host?: string
  /** Your App's own page (`/apps/<plugin>~<id>`): `navigate(basePath)` opens the standalone App. */
  basePath: string
  /**
   * A stable id of this pane: the panel's place and the session. Pass it as the `id` of
   * `walnut.ui.useView` and `walnut.ui.useDraft` to keep a choice per pane instead of per App.
   */
  paneId: string
  /** The document the pane shows, as you named it through `onDocumentPathChange`. Opaque to Walnut. Absent: none chosen. */
  documentPath?: string
  /** Say which document the pane shows now (null: none), so Walnut opens the same one next time. */
  onDocumentPathChange(path: string | null): void
  /** Navigate within the console (an App path, `/tasks/<id>`, ...). */
  navigate(path: string, options?: { replace?: boolean }): void
  /** Close the pane; the session's chat stays. */
  onClose(): void
}

export interface AppContribution {
  id: string
  title: string
  icon?: PluginComponent<{ size?: number }>
  component: PluginComponent<AppProps>
  /**
   * The same App drawn beside a session's chat (see SessionAppProps). Optional, and only
   * offered where the host knows it: a host older than this field ignores it, and the App's
   * own page works the same either way. Draw it in the pane's box only; it is unmounted when
   * the person closes the pane, opens another view there, or your plugin reloads.
   */
  sessionPane?: PluginComponent<SessionAppProps>
  badge?: AppBadge
  order?: number
  fullBleed?: boolean
  /** Default `'settings'` (off the Sidebar, on the Apps page). Ask for `'sidebar'` only for a surface someone lives in all day. */
  placement?: AppPlacement
}

export interface AppHandle extends Disposable {
  readonly path: string
  setBadge(value: AppBadge): void
}

export interface PageContribution {
  id: string
  path: string
  component: PluginComponent
  title?: string
}

/**
 * A settings panel your plugin draws itself (a sign-in, a token, choices a schema cannot
 * describe). It shows on your plugin's page in Apps, under Settings, above the form your
 * manifest's `configSchema` describes; `label` heads it when it says more than your
 * plugin's name. No plugin has a place in the Settings page itself.
 */
export interface SettingsContribution {
  id: string
  label: string
  component: PluginComponent
}

/**
 * Where a slot renders. A slot is ONE labelled fact the host prints with its own facts
 * about an object (a task, a session): the host writes the slot's `title` as the label
 * and your component renders the value, short enough for one line ("2h 10m", a link).
 *
 * - `'task.meta'`: with a task's id, created and updated time, in the task details popup.
 * - `'session.meta'`: at the top of a session's ⋮ menu, under the Panels row. The
 *   menu closes when your value navigates. The user may pin the fact from that row to
 *   the session's header (off by default); there it renders with `placement: 'header'`.
 *
 * - `'status-item.panel'`: inside the popover of one of YOUR status items (the server's
 *   `walnut.ui.statusItem`), under its title. Not a labelled fact: your component draws a
 *   small panel of its own (a picker, a form with its own Start). While it renders
 *   something, the host leaves out the item's `actions`, so the panel's buttons are the
 *   only ones; render `null` and the item's buttons come back. A host older than this
 *   target refuses it (`slot` throws), and the popover then shows the buttons as before,
 *   so keep the actions meaningful on their own. Call `close()` once the panel has done
 *   what it was opened for.
 *
 * - `'dialog'`: opened only by `ui.openDialog(id, args)` or your notice's `dialog` action.
 *   The host draws the title and close control. Your component owns its content and cleanup.
 *   Reloading or disabling the plugin unmounts it, never restarts work automatically.
 *
 * There is no slot a plugin puts on a session's header row by itself: its width belongs
 * to the host's own tools, and only the user decides to spend it.
 */
export type SlotTarget = 'task.meta' | 'session.meta' | 'status-item.panel' | 'dialog'

export interface TaskMetaSlotProps {
  taskId: string
  /** Navigate within the console (an App path, `/tasks/<id>`, ...). */
  navigate(path: string): void
}

export interface SessionMetaSlotProps {
  sessionId: string
  /** The session's task, when it has one. */
  taskId?: string
  /**
   * Where the value is drawn. `'menu'` (and absent, on an older host): beside its label
   * in the ⋮ menu. `'header'`: the user pinned it to the session's header row, where the
   * host prints NO label, so render the shortest form that still says what it is (an
   * icon and a number) and name it in the hover text.
   */
  placement?: 'menu' | 'header'
  navigate(path: string): void
}

export interface StatusItemPanelSlotProps {
  /** The status item's id as your server registered it ('rhythm'); one panel serves all of yours. */
  itemId: string
  /** Close the popover. */
  close(): void
  navigate(path: string): void
}

/** A host modal for your dialog slot. Use component-local state for sensitive inputs. */
export interface DialogSlotProps {
  args?: Record<string, unknown>
  /** Unmounts the component; release or cancel your own work in its effect cleanup. */
  close(): void
  /** Console paths only. Closes the dialog before navigating. */
  navigate(path: string): void
}

export interface SlotPropsByTarget {
  'dialog': DialogSlotProps
  'task.meta': TaskMetaSlotProps
  'session.meta': SessionMetaSlotProps
  'status-item.panel': StatusItemPanelSlotProps
}

export interface SlotContribution<T extends SlotTarget = SlotTarget> {
  /** Local id, unique within the plugin. */
  id: string
  target: T
  /** The fact's label ("Time"), or the dialog's accessible title. */
  title: string
  /**
   * The value, rendered once per object inside its own error boundary. Render nothing
   * (`null`) when there is nothing worth showing: the host then drops the label too.
   */
  component: PluginComponent<SlotPropsByTarget[T]>
  /** Sort weight among the plugins in the same slot. Default 500. */
  order?: number
}

export interface FileViewProps {
  cwd?: string
  host?: string
  sessionId?: string
  initialLine?: number
  initialTerm?: string
  memoryScope?: string
}

export interface TerminalViewProps {
  sessionId: string
  label?: string
  host?: string
}

/** What a drawing reports to its host as it changes (see DrawingViewProps.onState). */
export interface DrawingViewState {
  path: string
  title: string
  revision: string
  text: string
  elementCount: number
  unsaved: boolean
}

/**
 * Walnut's drawing canvas, so a small plugin can show one without bundling the editor.
 * Optional on the views object: a host older than it does not have it, so feature-detect.
 */
export interface DrawingViewProps {
  taskId?: string
  sessionId?: string
  /** The drawing to open. */
  documentPath?: string
  /** A draft's own id, for a drawing not saved yet. */
  draftId?: string
  onClose?(): void
  /** Store a pasted or dropped file; resolve with where it is kept, or null when it was not kept. */
  onAttach?(file: File): Promise<string | null>
  canAttach?: boolean
  onState?(state: DrawingViewState): void
  /**
   * The person picked another drawing (at once, not with the state updates); null: none open.
   * `change.renamedFrom` is set when it is the same drawing under a new name or folder.
   */
  onDocumentPathChange?(path: string | null, change?: { renamedFrom?: string }): void
  /**
   * What the person does on the canvas, as it happens: shapes drawn, changed or removed, the
   * selection, and the element under the pointer. Only the person's own steps: a scene that
   * arrives from outside (the AI's edit, another window) is not reported. Leave it out and the
   * canvas does no extra work. Optional on an older host: feature-detect by checking an event
   * ever arrives.
   */
  onActivity?(activity: DrawingActivity): void
  /** A control of yours in the drawing's top bar, before Walnut's own buttons (keep it small). */
  barExtra?: ReactNode
  /**
   * Something of yours over the canvas, such as a caption strip: the canvas box is
   * `position: relative`, so place it with `position: absolute` and keep it off the editor's own
   * toolbars (about 72 px at the top and at the bottom). It shows only while a drawing is open.
   */
  canvasExtra?: ReactNode
}

/**
 * One step on the canvas (`DrawingViewProps.onActivity`). `select` carries the whole selection
 * after the change (empty: cleared); `point` the element now under the pointer (empty: none).
 * A shape's `label` is its words (its own text, or the text inside it); a label inside a shape is
 * reported as the shape. `at` is `Date.now()` when it happened.
 */
export interface DrawingActivity {
  kind: 'add' | 'edit' | 'delete' | 'select' | 'point'
  ids: string[]
  labels: string[]
  at: number
}

/**
 * A session's full panel (history, composer, model and mode), drawn inside your App. It is
 * an embedded panel, not a home column: closing it, or closing it after a crash, only calls
 * `onClose` and never touches the person's session columns. Column lock does not apply here,
 * so `locked` and `onToggleLock` are accepted for compatibility and draw no lock control.
 */
export interface SessionViewProps {
  sessionId: string
  onClose(): void
  locked?: boolean
  onToggleLock?(): void
}

export type TaskViewCompletion = 'todo' | 'in_progress' | 'complete'
export type TaskViewTimeBasis = 'created' | 'updated' | 'created_or_updated'

export interface TaskViewQuery {
  completion?: TaskViewCompletion[]
  phases?: TaskPhase[]
  projects?: string[]
  priorities?: TaskPriority[]
  sources?: string[]
  sprints?: string[]
  tagsAny?: string[]
  tagsAll?: string[]
  pinned?: boolean
  unread?: boolean
  blocked?: boolean
  parentTaskId?: string
  groupId?: string
  time?: {
    basis: TaskViewTimeBasis
    last?: { value: number; unit: 'hours' | 'days' }
    from?: string
    until?: string
  }
}

export type TaskViewSortKey = 'title' | 'priority' | 'due' | 'session' | 'project'
export interface TaskViewSort { key: TaskViewSortKey; dir: 'asc' | 'desc' }

export interface TaskViewProps {
  project?: string | null
  query?: TaskViewQuery
  search?: string
  sort?: TaskViewSort | null
  grouped?: boolean
  toolbar?: boolean
  storageKey?: string
  /**
   * @deprecated Not called. A click on a task in a TaskView opens it on Walnut's Home with its
   * session, as a task click does everywhere in Walnut (2026-11-13). Kept so older plugins compile.
   */
  onOpenTask?(taskId: string): void
}

export interface ChatViewProps {
  agentId: string
  conversationId: string | null
  draftKey: string
  title?: string
  placeholder?: string
  emptyText?: string
  transformMessage?(text: string): string
  /** Sent once as the first user turn when the conversation is ready (through transformMessage). */
  autoSend?: string
  /** Called with the text after autoSend went out, so the opener can latch it and never re-send. */
  onAutoSent?(text: string): void
}

/**
 * Ask Walnut about one object the plugin shows (a message, a record), as an ordinary Ask Walnut session.
 *
 * The host draws its own draft panel (with `quote` above the composer) until the first question, then
 * the regular session panel. `contextBlock` rides the first question only, folded in the session under
 * a row named `contextName`. `objectKey` is scoped to the plugin by the host; reopening the same key
 * lands in the same session, and a `preset` with `autoSend` is sent once per session. Optional on the
 * views object: a host older than this view does not have it, so feature-detect and fall back.
 */
export interface AskObjectViewProps {
  objectKey: string
  title: string
  quote: { who: string; when: string; where: string; preview: string }
  contextBlock: string
  contextName: string
  /** Console agent that answers. Defaults to Walnut (`general`). */
  agentId?: string
  preset?: string
  autoSend?: boolean
  onClose(): void
  onBack?(): void
  /** CSS selector of what the keyboard returns to on close. */
  restoreFocusTo?: string
}

/** What a `MicButton` puts in `handleRef`. */
export interface MicButtonHandle {
  /** Stop and throw away a live recording, and forget what dictation wrote, so no late words land. */
  clear(): void
  /**
   * Recording, or its words still on their way. Optional: a host older than this API has none.
   * A send while it is true should call `finish()` first, the way the host's own composers do.
   */
  busy?(): boolean
  /**
   * Stop the recording (if any) and resolve once its words are in the box (the box's next
   * render holds them). `error` set: the dictation failed, so leave the text unsent.
   */
  finish?(): Promise<{ error: string | null }>
}

/**
 * Walnut's dictation for a text box you draw (a textarea or a one-line input): the mic of Walnut's own
 * composer, with the user's Voice settings and engine, words appearing while they speak when the engine
 * can, and the same retry menu on a right-click. Words go in through `onChange`, the way typing does: at
 * the caret, each live draft replacing the last, the final text taking the focus. It never sends
 * anything. While voice is not set up or not working, a click opens Settings → Voice instead.
 *
 * Call `handleRef.current.clear()` when you send the text or point the box at another draft, so words
 * still being transcribed never land twice or in the wrong draft. Optional on the views object: a host
 * older than this view does not have it, so feature-detect and draw no mic.
 */
export interface MicButtonProps {
  boxRef: RefObject<HTMLTextAreaElement | HTMLInputElement | null>
  value: string
  onChange(text: string): void
  disabled?: boolean
  size?: 'sm' | 'md'
  handleRef?: RefObject<MicButtonHandle | null>
}

export interface LinkOpenContext {
  /** Navigate within the console (an App path, `/tasks/<id>`, ...). */
  navigate(path: string): void
  /** `'click'` for a plain click, `'menu'` for the row in the link's right-click menu. */
  via: 'click' | 'menu'
}

/**
 * Links your plugin opens. A plain click on a matching link anywhere in the console (a
 * chat or session message, a note, a task, a Board) opens it with `open` instead of
 * leaving for the browser; a modifier click (Cmd, Ctrl, Shift, Alt) still goes to the
 * browser, and a right-click shows "Open in <title>", "Open in default browser" and
 * "Copy link".
 *
 * `patterns` use the browser-extension match pattern syntax, `<scheme>://<host><path>`:
 * scheme `http`, `https` or `*` (either); host `*`, `*.example.com` (the host and every
 * subdomain) or an exact host, compared case-insensitively with the port ignored; path
 * starting with `/` where `*` is any run of characters, matched against the path plus the
 * query, never the fragment. Example: `https://*.example.com/archives/*`.
 *
 * When several plugins take the same link, the first one registered wins.
 */
export interface LinkHandlerContribution {
  /** Local id, unique within the plugin. */
  id: string
  /** At least one, at most 32. A pattern that does not parse throws. */
  patterns: string[]
  /** What the right-click row says after "Open in". Defaults to your plugin's name. */
  title?: string
  /**
   * A finer test, run synchronously at click time after a pattern matched (a host you are
   * signed into, say). Return false to leave the link to the browser.
   */
  accepts?(url: URL): boolean
  /**
   * Open the link, usually by navigating to your App (`navigate(app.path + '?link=...')`).
   * Return `false` (or throw) when you cannot, and the host opens it in the default
   * browser instead. Decide quickly: a browser may refuse a window opened long after the
   * click, so an asynchronous `false` falls back only on a best-effort basis.
   */
  open(url: URL, context: LinkOpenContext): boolean | void | Promise<boolean | void>
}

export interface WebUiService {
  app(contribution: AppContribution): AppHandle
  page(contribution: PageContribution): Disposable
  settings(contribution: SettingsContribution): Disposable
  /**
   * Draw a small piece of UI inside a host surface (see SlotTarget). Optional: a host
   * older than slots does not have it, so call it as `walnut.ui.slot?.(...)`.
   */
  slot?<T extends SlotTarget>(contribution: SlotContribution<T>): Disposable
  /**
   * Open your `target: 'dialog'` slot by its LOCAL id. Args stay in memory in this window,
   * never in view memory, drafts, URLs or storage. The same id stays open with its original
   * args and component state; another dialog returns false until the first closes. True
   * means opened or already open. Optional on older hosts: feature-detect it.
   */
  openDialog?(id: string, args?: Record<string, unknown>): boolean
  /**
   * Open matching links in your plugin (see LinkHandlerContribution). Optional: a host
   * older than link handlers does not have it, so call it as `walnut.ui.link?.(...)`.
   */
  link?(contribution: LinkHandlerContribution): Disposable
  injectCss(css: string): Disposable
  /**
   * `useState` for a view choice of your App's own (a pane shown or hidden, the tab it is on,
   * the item it shows), kept by Walnut: it comes back after your plugin reloads, the page
   * reloads, the user visits another page and returns, or the app restarts, and it follows the
   * user to their other devices. Call it in a component like `useState`:
   * `const [showPane, setShowPane] = walnut.ui.useView('showPane', true)`; a name is letters,
   * digits, `_` and `-`. `options.id` keeps one value per item (`{ id: problemId }`). A stored
   * value of another type than `initial`, or one `options.accept` refuses, reads as `initial`
   * (keep `accept` a check of the value's shape: it is asked when the stored value changes). A passing thing (a menu, a dialog, a
   * busy flag, fetched data) stays in `useState`. The views Walnut gives you (SessionView and
   * the rest) keep their own state with no help. Optional: a host older than it does not have
   * it, so feature-detect (`walnut.ui.useView ?? useState`-style fallbacks are fine).
   */
  useView?<T>(name: string, initial: T | (() => T), options?: { id?: string; accept?: (value: unknown) => boolean }): [T, (next: T | ((prev: T) => T)) => void]
  /**
   * The words the user is typing in a box of yours (code, a note, an answer), kept by Walnut the
   * way every Walnut input box keeps its draft: written as they are typed, there again after your
   * plugin reloads, the page reloads, the user visits another page or the app restarts, one draft
   * per name and `options.id` (`useDraft('code', { id: problemId })`), never evicted, and never in
   * the synced settings. Call it like `useState` for a string: `const [code, setCode, clearCode]
   * = walnut.ui.useDraft('code', { id })`; call `clearCode()` once the words are sent or saved. A
   * change made in another window shows the next time the box mounts, never while it is on screen.
   * Each tab of a browser keeps its own `useView` values too: another tab's pick shows at the next
   * mount, never under the user's hands. Optional: feature-detect it on an older host.
   */
  useDraft?(name: string, options?: { id?: string }): [string, (next: string | ((prev: string) => string)) => void, () => void]
  /**
   * Whether one of Walnut's experiments (Settings, Experimental) is on, as a hook: it changes when
   * the person flips the switch. An id Walnut does not know reads false. Optional: feature-detect.
   */
  useExperimental?(id: string): boolean
  readonly views: {
    CalendarView: PluginComponent
    FileView: PluginComponent<FileViewProps>
    NoteView: PluginComponent
    TerminalView: PluginComponent<TerminalViewProps>
    SessionView: PluginComponent<SessionViewProps>
    TaskView: PluginComponent<TaskViewProps>
    ChatView: PluginComponent<ChatViewProps>
    AskObjectView?: PluginComponent<AskObjectViewProps>
    /** Dictation into your own text box (see MicButtonProps). Optional on the views object: feature-detect. */
    MicButton?: PluginComponent<MicButtonProps>
    /** Walnut's drawing canvas (see DrawingViewProps). Optional on the views object: feature-detect. */
    DrawingView?: PluginComponent<DrawingViewProps>
    /**
     * Your plugin's generated Settings form (manifest `configSchema` + `uiHints`), the same rows
     * your plugin's page in Apps draws under Settings, with their Save. Render it inside your own
     * App when the page IS the settings, and declare `settingsIn: 'app'` in the manifest so your
     * page in Apps links to your App instead of drawing a second copy. Optional on the views
     * object: feature-detect.
     */
    PluginSettingsView?: PluginComponent<Record<string, never>>
    /**
     * The two choices Walnut offers on one piece of content (Talk to CEO, New task) as buttons;
     * see `walnut.content`. Optional on the views object: feature-detect.
     */
    ContentActions?: PluginComponent<ContentActionsViewProps>
    /**
     * Where Walnut's router sent one incoming item of yours (a chat message you entered with
     * `walnut.router.intake`): which router processed it, then what it decided, the same line Mail
     * shows. It renders nothing for an item no router reads. Optional on the views object: feature-detect.
     */
    RouteLine?: PluginComponent<RouteLineViewProps>
    /**
     * What one task asks the person now (a question with its choices, an approval, a letter), as the
     * same cards Home draws under the task's row: an answer here is that answer, and every other
     * place shows it at once. Draw it beside the thing the task is about. It renders nothing for a
     * task that asks nothing. Optional on the views object: feature-detect.
     */
    TaskAsks?: PluginComponent<TaskAsksViewProps>
    /**
     * Walnut's own choice controls, so a pick in your App looks and works as every other one in the
     * console (one look per kind: a round segmented track, round tabs, the one checkbox). Draw these
     * instead of your own; a class of yours passed as `className` only places them. Optional on the
     * views object: feature-detect (an older host has none of them).
     */
    Segmented?: PluginComponent<SegmentedViewProps>
    Tabs?: PluginComponent<TabsViewProps>
    Checkbox?: PluginComponent<CheckboxViewProps>
    Radio?: PluginComponent<RadioViewProps>
    Switch?: PluginComponent<SwitchViewProps>
    Chip?: PluginComponent<ChipViewProps>
  }
}

/**
 * One value of a `SegmentedView` (a picker of one of 2 to 6 values inline: a range, a view mode) or
 * one tab of a `TabsView` (switching between the pages of your App).
 */
export interface ChoiceItem<V extends string = string> {
  value: V
  label: ReactNode
  /** A number after a tab's label, muted (tabs only). */
  count?: ReactNode
  /** The accessible name when the label is not text. */
  ariaLabel?: string
  title?: string
  testId?: string
  /** This one value cannot be picked now (say why in `title`). */
  disabled?: boolean
}

/**
 * Walnut's segmented control: a round track with the picked value a lifted thumb, arrow keys move
 * and pick, the thumb slides. One of 2 to 6 short values of a setting or a view mode. It never runs
 * past its container (it scrolls). `size="sm"` in a menu row or a popover; `fill` makes the values
 * equal across the line. `value={null}` picks nothing. `className` places it (margin, flex), never a look.
 */
export interface SegmentedViewProps<V extends string = string> {
  value: V | null
  options: ReadonlyArray<ChoiceItem<V>>
  onChange(value: V): void
  'aria-label': string
  size?: 'md' | 'sm'
  fill?: boolean
  wrap?: boolean
  disabled?: boolean
  className?: string
  'data-testid'?: string
}

/**
 * Walnut's tabs: a strip of round tabs at the top of a pane, the selected one in the accent's tint,
 * a line under the strip (`flush` drops it under a header with its own); arrow keys, Home and End
 * move and select. For switching between the pages or panels of one view; for a value or a mode of
 * the same content use `SegmentedView`.
 */
export interface TabsViewProps<V extends string = string> {
  value: V
  items: ReadonlyArray<ChoiceItem<V>>
  onChange(value: V): void
  'aria-label': string
  flush?: boolean
  className?: string
  'data-testid'?: string
}

/**
 * Walnut's checkbox: the native box drawn as everywhere else, with its label as one clickable row.
 * For picking items of a list, or a choice a form applies on Save or Start; an on/off setting that
 * takes effect at once is a `SwitchView`.
 */
export interface CheckboxViewProps {
  checked: boolean
  onChange(checked: boolean): void
  /** Some, not all (a dash): the box of a group whose items are partly picked. */
  indeterminate?: boolean
  label?: ReactNode
  /** A muted line under the label. */
  detail?: ReactNode
  /** The accessible name when there is no `label`. */
  'aria-label'?: string
  /** The box's id, for a `<label htmlFor>` of your own elsewhere in the row. */
  id?: string
  disabled?: boolean
  title?: string
  /** Placement of the row (margin, flex), never a look. */
  className?: string
  'data-testid'?: string
}

/** Walnut's radio: one of a few choices that each need a line of words, in a column. */
export interface RadioViewProps {
  checked: boolean
  /** Called when this radio is picked. */
  onChange(): void
  /** The native group name: one per column of radios. */
  name: string
  label?: ReactNode
  detail?: ReactNode
  disabled?: boolean
  title?: string
  className?: string
  'data-testid'?: string
}

/** Walnut's switch: an on/off setting that takes effect at once. `size="sm"` in a dense row. */
export interface SwitchViewProps {
  checked: boolean
  onChange(checked: boolean): void
  'aria-label': string
  disabled?: boolean
  /** Turning now (the setting is being written). */
  busy?: boolean
  size?: 'md' | 'sm'
  title?: string
  className?: string
  'data-testid'?: string
}

/**
 * Walnut's chip: a filter over a list (one or several on), 24 px and round, its label cut with an
 * ellipsis (give the whole name in `title`) and an optional muted `count` after it.
 */
export interface ChipViewProps {
  pressed: boolean
  onClick(): void
  children: ReactNode
  count?: ReactNode
  title?: string
  disabled?: boolean
  className?: string
  'data-testid'?: string
}

/** The task whose asks `TaskAsks` draws. */
export interface TaskAsksViewProps {
  taskId: string
}

/** One item as your plugin entered it into the router: its kind, account and message id. */
export interface RouteLineViewProps {
  kind: 'slack' | 'mail' | 'wechat'
  account: string
  message: string
  /** `reader`: both layers, for a message's own view; `row` (default): the decision on one line. */
  surface?: 'row' | 'reader'
}

/** A login to keep in the person's Passwords: the exact title and its password, nothing else. */
export interface PasswordSaveInput {
  title: string
  password: string
}

/**
 * What came of a save. `locked`: Passwords is locked in this window, so nothing was written;
 * `ambiguous`: more than one item has that title, so none was changed; `exists`: the one item with
 * that title is not one this plugin may change (not a login, or a website login it did not save),
 * so it was left alone; `conflict`: the item kept changing while it was saved; `unavailable`: the
 * vault refused or could not be reached (a test run, another device than the Mac).
 */
export type PasswordSaveResult =
  | { saved: true; action: 'created' | 'updated' | 'unchanged' }
  | { saved: false; reason: 'locked' | 'ambiguous' | 'exists' | 'conflict' | 'invalid' | 'unavailable' }

/**
 * Where this window's Passwords stands: `unlocked` (a save writes now), `locked` (a save answers
 * `locked`; `unlock()` asks the person), `not_set_up` (the person has no Passwords yet), or
 * `unavailable` (it could not be read: another device than the Mac, a server that is away).
 */
export type PasswordsState = 'unlocked' | 'locked' | 'not_set_up' | 'unavailable'

export interface PasswordsService {
  /**
   * Keeps a secret the person just typed into your App (and that you know works) in their
   * Passwords, under exactly `title`: creates the login (tagged `plugin:<your id>`), or sets the
   * password of the one item with that title when it is a login you saved or one with no website.
   * It writes through this window's own unlock, never unlocks or prompts, and never reads a value
   * back to you.
   */
  save(input: PasswordSaveInput): Promise<PasswordSaveResult>
  /** This window's Passwords state, read without unlocking anything. Absent on an older host. */
  state?(): Promise<PasswordsState>
  /**
   * Asks the person to unlock Passwords in this window, from their own click (a button such as
   * "Unlock Passwords and save"): Walnut shows its own unlock over your App, naming your plugin and
   * `reason`, or uses an unlock already made on this computer with no prompt. The master password
   * never reaches you. True once this window is unlocked (at once when it already was), false when
   * the person cancelled or Passwords is not set up. Absent on an older host.
   */
  unlock?(input?: { reason?: string }): Promise<boolean>
}

/** What `walnut.stt.transcribe` answers. */
export interface SttTranscript {
  text: string
  durationMs: number
  /** Walnut keeps the audio it transcribed (the person's Voice history): this take's id there. */
  recordingId?: string
}

/**
 * Walnut's speech to text, the same the person's own mic buttons use: their engine, language
 * and vocabulary from Settings, Voice, wherever it runs (this computer, another host, a cloud
 * service). Each call is one take; for times within a long recording, cut it where the person
 * pauses and send the pieces one by one (you know when each piece started).
 */
export interface SttService {
  /**
   * The words in `audio` (webm, wav, mp3, ogg, mp4, m4a or flac; at most about 18 MB). `format`
   * defaults from the blob's type. Rejects with the engine's reason when it fails; aborting
   * `signal` cancels.
   */
  transcribe(audio: Blob, options?: { format?: string; language?: string; signal?: AbortSignal }): Promise<SttTranscript>
}

/**
 * The focus space your App is in, when it starts fresh there (manifest `focusSpaces: "scoped"`).
 * Entering or leaving such a space activates your web half again, so a module-level cache starts
 * empty and these answers never change under a running activation. `useView` and `useDraft` are
 * the space's own already; use `storage` for what you keep in the browser yourself.
 */
export interface WebFocusService {
  /** null in Main, and in a space where your App is the same as Main's. */
  readonly spaceId: string | null
  /** localStorage or sessionStorage with this space's own keys; in Main, the plain keys. */
  storage(kind: 'local' | 'session'): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
}

export interface WalnutWebApi {
  readonly pluginId: string
  readonly pluginName: string
  readonly walnutVersion: string
  readonly signal: AbortSignal
  readonly log: PluginLogger
  readonly events: EventApi
  readonly ops: OpsService
  readonly ws: {
    call<T = unknown>(id: string, payload?: unknown): Promise<T>
  }
  readonly http: {
    fetch(url: string, init?: PluginFetchInit): Promise<PluginFetchResponse>
  }
  readonly ui: WebUiService
  /** Absent on an older Walnut: `walnut.focus?.storage('local') ?? window.localStorage`. */
  readonly focus?: WebFocusService
  /**
   * Share what this App shows with the AI working on a task (see the server
   * `AppStateService`): the latest JSON object wins, and the next message into the
   * task's session carries what changed. Calls within 300 ms are folded into one
   * request, so publishing on every keystroke is fine.
   */
  readonly appState: {
    publish(taskId: string, state: Record<string, unknown>, options?: AppStatePublishOptions): Promise<{ version: number; kept: boolean }>
    clear(taskId: string): Promise<void>
  }
  /**
   * The user's AI from the browser, the same call as the server's `walnut.ai` (no key, Walnut
   * picks the route). Calls count as interactive, `onText` streams, and aborting `signal` (pass
   * your App's unmount signal) cancels the run. Spend counts against your plugin's budget.
   */
  readonly ai: AiService
  /**
   * What to offer on one piece of content your App shows (an email, a message): Talk to CEO and
   * New task, the same two everywhere in Walnut. Never make a task from content yourself
   * (`walnut-plugin validate` warns on it); hand the content here. Optional: a host older than it
   * does not have it, so feature-detect.
   */
  readonly content?: ContentActionsService
  /**
   * The person's Passwords, write only: keep a secret they typed into your App. Optional: a host
   * older than it does not have it, so feature-detect.
   */
  readonly passwords?: PasswordsService
  /** Speech to text (see SttService). Optional: a host older than it does not have it, so feature-detect. */
  readonly stt?: SttService
  /**
   * Keep the page while your App does something a load of it would end and the page cannot see: a
   * microphone you opened yourself, sound from an `Audio` that is no element of the page. A window
   * nobody uses loads a newer Walnut by itself; it asks `read` right before, and waits while it is
   * true. Answer from your own state, and dispose it (or let your plugin be turned off) to release.
   * Optional: a host older than it does not have it: `walnut.holdPage?.(() => recorder.recording)`.
   */
  readonly holdPage?: (read: () => boolean) => Disposable
  readonly unsafe: {
    readonly react: unknown
    readonly host: unknown
    readonly dom: unknown
  }
}

export interface WalnutWebPlugin {
  activate(walnut: WalnutWebApi): void | Disposable | Promise<void | Disposable>
  deactivate?(): void | Promise<void>
}

export function defineWebPlugin<T extends WalnutWebPlugin>(plugin: T): T {
  return plugin
}
