/**
 * Where plugins draw inside a host surface (`walnut.ui.slot`, packages/plugin-api web.ts).
 *
 * A surface places ONE <PluginSlots target=… props=…/> where its slot belongs; every
 * active plugin's contribution for that target renders there, in order, each inside
 * its own PluginBoundary, so a plugin that throws costs its own value and nothing of the
 * panel around it. With no contribution it renders nothing at all: no wrapper, no gap.
 *
 * Most targets are a labelled fact (the task's metadata, the top of the session menu), so a
 * surface wraps each slot in <PluginSlotFact>, which prints the slot's title in the
 * surface's own label style and hides the whole fact while the plugin renders nothing.
 * The one unlabelled place is the session header, and only for the session facts the
 * user pinned there (web/src/components/sessions/SessionMetaFacts.tsx). The other kind is a
 * panel: `status-item.panel` draws inside the plugin's own status item popover
 * (web/src/components/layout/SidebarStatusItems.tsx).
 */
import { Fragment, useCallback, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { useRouteNavigate } from '@/hooks/useRouteNavigate'
import { afterPhoneOverlayBacks } from '@/hooks/usePhoneOverlayHistory'
import { PluginBoundary } from '@/components/common/PluginBoundary'
import { isPopoutPath } from '@/popout/openPopout'
import { usePluginUi } from './hooks'
import '@/styles/plugin-slots.css'
import type {
  PluginSlotContribution, PluginSlotPropsByTarget, PluginSlotTarget, RegisteredUiContribution,
} from './types'

export type SlotEntry = RegisteredUiContribution<PluginSlotContribution>

const DEFAULT_ORDER = 500

// Dialogs are selected by owner and local id by PluginDialogHost, never broadcast to a surface.
type SurfaceSlotTarget = Exclude<PluginSlotTarget, 'dialog'>

interface PluginSlotsProps<T extends SurfaceSlotTarget> {
  target: T
  props: Omit<PluginSlotPropsByTarget[T], 'navigate'>
  /** Wrap each rendered slot. Default: rendered as is. */
  wrap?: (entry: SlotEntry, node: ReactNode) => ReactNode
  /** Only these slots (the ones the user pinned to a session header). Default: all. */
  include?: (entry: SlotEntry) => boolean
  /** A wrapper element around all of them, rendered only when there is at least one. */
  className?: string
  /**
   * Runs before a slot navigates. A surface that floats over the page (the task detail
   * modal, the session menu) closes itself here; otherwise it would stay on top of the
   * page the slot opened.
   */
  onNavigate?: () => void
}

export function PluginSlots<T extends SurfaceSlotTarget>({ target, props, wrap, include, className, onNavigate }: PluginSlotsProps<T>) {
  const ui = usePluginUi()
  // Not useNavigate(): slots sit in every chat panel's header, and it ran each of them again on
  // every move of the URL. A slot's path is resolved as the router's own navigate resolves it
  // from here, a relative one included (hooks/useRouteNavigate.tsx).
  const { navigate: routerNavigate, resolve: resolveRoute, outlet: routeNavigateOutlet } = useRouteNavigate()
  const navigate = useCallback((path: string) => {
    // A pop-out tab is one task or one session on its own; leaving it would lose it.
    // Open the destination in a tab of its own instead.
    if (isPopoutPath(window.location.pathname)) {
      window.open(path, '_blank')
      return
    }
    // Read into its address now, while the slot is here: the host's close below takes the slot
    // away (and on a phone the move waits for that close), and a relative path can be read only
    // from where the slot sits.
    const to = resolveRoute(path)
    onNavigate?.()
    // On a phone the host's close is a history back; a push made before it lands is undone.
    afterPhoneOverlayBacks(() => routerNavigate(to))
  }, [routerNavigate, resolveRoute, onNavigate])
  const entries = useMemo(
    () => ui.slots
      .filter((entry) => entry.value.target === target && (!include || include(entry)))
      .sort((a, b) => ((a.value.order ?? DEFAULT_ORDER) - (b.value.order ?? DEFAULT_ORDER)) || a.key.localeCompare(b.key)),
    [ui.slots, target, include],
  )
  if (entries.length === 0) return null
  const nodes = entries.map((entry) => {
    // The registry holds every target's slots in one list; this one's target was filtered above.
    const Component = entry.value.component as unknown as ComponentType<Record<string, unknown>>
    const node = (
      <PluginBoundary
        key={entry.key}
        pluginId={entry.pluginId}
        pluginName={entry.pluginName}
        resetKey={entry.generation}
        compact
        // A broken slot disappears; the boundary's own log line names the plugin.
        fallback={null}
      >
        <Component {...props} navigate={navigate} />
      </PluginBoundary>
    )
    return wrap ? <Fragment key={entry.key}>{wrap(entry, node)}</Fragment> : node
  })
  // The outlet draws nothing: it is where a slot's relative path is read (useRouteNavigate).
  return className ? <div className={className}>{nodes}{routeNavigateOutlet}</div> : <>{nodes}{routeNavigateOutlet}</>
}

interface PluginSlotFactProps {
  entry: SlotEntry
  children: ReactNode
  className?: string
  labelClassName?: string
  valueClassName?: string
  /** Text before the label, for a fact inside a run of text (" · "). */
  separator?: string
  /** After the value, shown with it (the menu's pin-to-header toggle). */
  trailing?: ReactNode
}

/**
 * One slot as a labelled fact: the slot's title, then the plugin's value. The fact is
 * hidden while the value is empty (the plugin rendered null: no data, not loaded yet, a
 * replica without the store), so a label never stands alone.
 */
export function PluginSlotFact({ entry, children, className, labelClassName, valueClassName, separator, trailing }: PluginSlotFactProps) {
  const valueRef = useRef<HTMLSpanElement>(null)
  const [empty, setEmpty] = useState(true)
  useLayoutEffect(() => {
    const el = valueRef.current
    if (!el) return
    const check = () => setEmpty(el.childNodes.length === 0)
    check()
    const observer = new MutationObserver(check)
    observer.observe(el, { childList: true })
    return () => observer.disconnect()
  }, [])
  return (
    <span
      className={className}
      data-slot={entry.key}
      // An inline style, not the `hidden` attribute: a surface's display rule would beat that.
      style={empty ? { display: 'none' } : undefined}
    >
      {/* No label while empty: a hidden fact must not even count as a label. */}
      {!empty && <>{separator}<span className={labelClassName}>{entry.value.title}</span>{' '}</>}
      <span ref={valueRef} className={valueClassName}>{children}</span>
      {!empty && trailing}
    </span>
  )
}
