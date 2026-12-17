"use client"

import * as React from "react"
import {
  ArrowClockwise,
  ArrowSquareOut,
  ArrowUUpLeft,
  ArrowsLeftRight,
  CaretDown,
  CaretLeft,
  CaretRight,
  CaretUp,
  ChatCircle,
  ChatsCircle,
  CornersIn,
  CornersOut,
  Cursor,
  Eye,
  EyeSlash,
  FrameCorners,
  Minus,
  PencilSimple,
  Plus,
  Question,
  Slideshow,
  SquareSplitHorizontal,
  Star,
  X,
} from "koala-icons"

import { cn } from "@/lib/utils"
import type {
  CanvasComment,
  CanvasDrawing,
  CanvasInkColor,
  CanvasRequest,
  CanvasRequestKind,
  CanvasState,
  CanvasVerdict,
  CanvasView,
  CanvasViewMode,
} from "../store"
import {
  Toolbar,
  ToolbarButton,
  ToolbarSeparator,
  ToolbarTitle,
  ToolbarToggleGroup,
  ToolbarToggleItem,
  EmptyNote,
} from "./canvas-toolbar"
import { useLiveFrames } from "./use-live-frames"
import { toast } from "@/components/ui/toast"

import {
  boundsOf,
  breakpointOf,
  clampFrameSize,
  fitCamera,
  layoutFrames,
  ROW_GAP,
  snapWidth,
  type Camera,
  type Inset,
  type PlacedFrame,
} from "./camera"
import { describeTarget, sendOp } from "./canvas-api"
import { CommentPin, CommentsPanel, DraftPin, isAnswered, type CommentDraft } from "./canvas-comments"
import {
  INK_MODE_KEYS,
  INK_SCREEN_SIZE,
  InkLayer,
  InkToolbar,
  inkHit,
  inkOffset,
  type InkMode,
  type InkStroke,
} from "./canvas-ink"
import { RequestButton, VERDICT_LABEL } from "./canvas-requests"
import { useCamera } from "./use-camera"
import { FilmStrip, FramePicker, PickerButton, SliderDivider, ViewSwitch, VIEW_LABEL } from "./canvas-views"

type Tool = "move" | "comment" | "draw"
type InsetKind = "canvas" | "focus" | "slider" | "single"
type Pair = [string, string]

/** The divider moves this much of the pair's width per arrow key (Shift: a quarter). */
const SPLIT_STEP = 0.05
/** A view the page sent is ignored when it comes back on the stream within this window. */
const VIEW_ECHO_MS = 4000

const viewKeyOf = (mode: CanvasViewMode, pair: Pair | null | undefined, frame: string | null | undefined) =>
  JSON.stringify([mode, pair ?? null, frame ?? null])
type Undo = { kind: "added"; ids: string[] } | { kind: "removed"; drawings: CanvasDrawing[] }
type Scroll = { x: number; y: number }
type Area = { x: number; y: number; width?: number; height?: number }
type Edge = "x" | "y" | "xy"
type Resize = { id: string; width: number; height: number }

const ZOOM_STEP = 1.25
const DIM_GAP = 14
const LABEL_GAP = 30
const ROW_LABEL_GAP = 56
const DRAG_THRESHOLD = 4

const isTyping = (target: EventTarget | null) => {
  const el = target as HTMLElement | null
  return Boolean(el?.closest?.("input, textarea, select, [contenteditable=''], [contenteditable='true']"))
}

/** How long a fresh selection keeps its shield, so a double-click on a frame still means Focus. */
const DOUBLE_CLICK_MS = 350

/** Keys the canvas takes back from a frame's page when you are not typing in it. */
const FRAME_KEYS = new Set(["c", "v", "d", "p", "m", "x", "f", "s", "o"])
/** With Cmd/Ctrl: zoom and undo stay the canvas's, never the browser's. */
const MOD_KEYS = new Set(["=", "+", "-", "0", "z"])
/** Arrows step between frames from a live, merely selected frame; in Focus they scroll the page. */
const ARROW_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"])

/** Inside a menu, listbox or grid the letters and arrows are the widget's (typeahead, moving). */
const inWidget = (target: EventTarget | null) =>
  Boolean(
    (target as HTMLElement | null)?.closest?.(
      "[role=menu], [role=menubar], [role=listbox], [role=combobox], [role=grid], [role=tree], [role=tablist], [role=radiogroup], [role=slider]",
    ),
  )

/** What a frame shows when its page is on another origin and can't be read. */
const FOREIGN_PAGE = "\u0000foreign"

/**
 * A page as the canvas compares it: path for the canvas's own origin, the full URL otherwise. The
 * hash is left out, an in-page anchor is still the same page.
 */
const pageKey = (src: string) => {
  try {
    const url = new URL(src, window.location.href)
    url.hash = ""
    return url.origin === window.location.origin ? url.pathname + url.search : url.href
  } catch {
    return src
  }
}

const isForeignSrc = (src: string) => {
  try {
    return new URL(src, window.location.href).origin !== window.location.origin
  } catch {
    return false
  }
}

/**
 * Frames run sandboxed: scripts, forms, popups and modals work, but a page can't navigate the
 * canvas tab itself (a target="_top" link or frame-busting script) now that one click reaches it.
 */
const FRAME_SANDBOX =
  "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"

/** Give the keyboard back to the canvas when an iframe holds it. */
const reclaimFocus = () => {
  const active = document.activeElement
  if (active instanceof HTMLIFrameElement) active.blur()
  if (document.activeElement instanceof HTMLIFrameElement) window.focus()
}

const loadPref = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => {
  try {
    const value = localStorage.getItem(`koala-canvas:${key}`)
    return value && (allowed as readonly string[]).includes(value) ? (value as T) : fallback
  } catch {
    return fallback
  }
}

const savePref = (key: string, value: string) => {
  try {
    localStorage.setItem(`koala-canvas:${key}`, value)
  } catch {}
}

const INK_MODES: readonly InkMode[] = ["pen", "marker", "arrow", "rect", "ellipse", "eraser"]
const INK_COLORS_LIST: readonly CanvasInkColor[] = ["lime", "red", "amber", "blue", "white"]

const VERDICT_ICON: Record<CanvasVerdict, typeof Star> = { pick: Star, maybe: Question, out: X }
const OUT_ROW = "Out"

const VERDICT_KEY: Record<string, CanvasVerdict> = { p: "pick", m: "maybe", x: "out" }

function VerdictMark({ verdict }: { verdict: CanvasVerdict }) {
  const Icon = VERDICT_ICON[verdict]
  return (
    <span
      className={cn(
        "flex size-4 shrink-0 items-center justify-center rounded-full",
        verdict === "pick" && "bg-brand text-brand-foreground",
        verdict === "maybe" && "text-foreground ring-1 ring-foreground/50 ring-inset",
        verdict === "out" && "text-muted-foreground",
      )}
    >
      <Icon weight={verdict === "pick" ? "fill" : "bold"} className="size-2.5" aria-hidden />
      <span className="sr-only">{VERDICT_LABEL[verdict]}</span>
    </span>
  )
}

function VerdictGroup({ value, onChange }: { value: CanvasVerdict | null; onChange: (verdict: CanvasVerdict | null) => void }) {
  return (
    <ToolbarToggleGroup
      type="single"
      value={value ?? ""}
      onValueChange={(next) => onChange((next || null) as CanvasVerdict | null)}
      aria-label="Verdict"
    >
      {(["pick", "maybe", "out"] as const).map((verdict) => {
        const Icon = VERDICT_ICON[verdict]
        return (
          <ToolbarToggleItem
            key={verdict}
            value={verdict}
            tooltip={VERDICT_LABEL[verdict]}
            shortcut={verdict === "pick" ? "P" : verdict === "maybe" ? "M" : "X"}
            aria-label={VERDICT_LABEL[verdict]}
          >
            <Icon weight={verdict === "pick" && value === "pick" ? "fill" : "bold"} />
          </ToolbarToggleItem>
        )
      })}
    </ToolbarToggleGroup>
  )
}

const FrameView = React.memo(function FrameView({
  frame,
  src,
  interactive,
  dimmed,
  out,
  lifted,
  reloadKey,
  shield,
  hidden = false,
  clip,
  above = false,
  down = false,
  parked = false,
  onRetry,
  onFrameLoad,
  onHover,
}: {
  frame: PlacedFrame
  src: string
  interactive: boolean
  dimmed: boolean
  out: boolean
  lifted: boolean
  reloadKey: number
  shield: React.ReactNode
  /** Out of the current view (Slider, One by one): kept mounted, so the page never reloads. */
  hidden?: boolean
  /** The slider's side: a CSS clip-path in the frame's own pixels. */
  clip?: string
  above?: boolean
  /** Its server doesn't answer: a placeholder (or its snapshot) instead of a black page. */
  down?: boolean
  /** Far from the view (or tiny with a snapshot): no page, its snapshot or the bare ground instead. */
  parked?: boolean
  onRetry?: (id: string) => void
  onFrameLoad: (id: string, element: HTMLIFrameElement) => void
  onHover: (id: string, inside: boolean) => void
}) {
  return (
    <div
      data-frame={frame.id}
      aria-hidden={hidden || undefined}
      // On the frame itself, not its shield: a live frame has no shield, and the hover must still
      // end when the pointer leaves it, or the deselected frame kept a stale hover ring.
      onPointerEnter={() => onHover(frame.id, true)}
      onPointerLeave={() => onHover(frame.id, false)}
      style={{ left: frame.left, top: frame.top, width: frame.width, height: frame.height, clipPath: clip, zIndex: above ? 1 : undefined }}
      className={cn(
        "absolute overflow-clip rounded-[3px] bg-background ring-1 ring-(--canvas-stroke) transition-[opacity,box-shadow] duration-base ease-out",
        lifted ? "shadow-2xl" : "shadow-[0_1px_2px_0_oklch(0_0_0/0.25),0_8px_24px_-6px_oklch(0_0_0/0.45)]",
        hidden ? "pointer-events-none invisible opacity-0" : dimmed ? "opacity-30" : out && "opacity-45",
      )}
    >
      {frame.kind === "image" ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={frame.src} alt={frame.title} draggable={false} className="block size-full object-cover object-top" />
      ) : parked ? (
        frame.snapshot && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={frame.snapshot.src} alt={frame.title} draggable={false} className="block size-full object-cover object-top" />
        )
      ) : (
        <iframe
          key={reloadKey}
          src={src}
          title={frame.title}
          sandbox={FRAME_SANDBOX}
          allow="fullscreen; clipboard-read; clipboard-write"
          onLoad={(event) => onFrameLoad(frame.id, event.currentTarget)}
          className={cn("block size-full border-0 bg-background", !interactive && "pointer-events-none")}
        />
      )}
      {!interactive && shield}
      {down && frame.kind !== "image" && <FrameDown frame={frame} src={src} onRetry={onRetry} />}
    </div>
  )
})

/** What a frame shows while its server doesn't answer: its snapshot if it has one, else a note. */
function FrameDown({ frame, src, onRetry }: { frame: PlacedFrame; src: string; onRetry?: (id: string) => void }) {
  const address = (() => {
    try {
      return new URL(src, window.location.href).href
    } catch {
      return src
    }
  })()
  const retry = (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation()
        onRetry?.(frame.id)
      }}
      className="pointer-events-auto inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-sm bg-popover px-2.5 text-sm font-medium text-popover-foreground shadow-sm ring-1 ring-border ring-inset transition-[background-color] duration-fast ease-out outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-brand [&_svg]:size-4"
    >
      <ArrowClockwise weight="bold" aria-hidden />
      Reload
    </button>
  )
  if (frame.snapshot)
    return (
      <div className="pointer-events-none absolute inset-0 bg-background">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={frame.snapshot.src} alt={`${frame.title}, snapshot`} draggable={false} className="block size-full object-cover object-top" />
        <div className="absolute top-3 left-3 flex items-center gap-2">
          <span
            title={`The server isn't answering (${address}). This is a picture from ${new Date(frame.snapshot.at).toLocaleString()}.`}
            className="inline-flex h-6 items-center gap-1.5 rounded-sm bg-popover px-2 text-xs font-medium text-popover-foreground shadow-sm ring-1 ring-border ring-inset"
          >
            <span aria-hidden className="size-1.5 rounded-full bg-warning" />
            Snapshot
          </span>
          {retry}
        </div>
      </div>
    )
  return (
    <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background p-6 text-center">
      <p className="text-base font-medium text-balance text-foreground">This frame's server isn't answering</p>
      <p className="max-w-full truncate font-mono text-sm text-muted-foreground" title={address}>
        {address}
      </p>
      {retry}
    </div>
  )
}

function Dimension({
  left,
  top,
  length,
  value,
  vertical = false,
  hidden = false,
}: {
  left: number
  top: number
  length: number
  value: number
  vertical?: boolean
  hidden?: boolean
}) {
  return (
    <div
      aria-hidden
      style={vertical ? { left, top, height: length } : { left, top, width: length }}
      className={cn(
        "absolute flex items-center justify-center text-muted-foreground transition-opacity duration-base ease-out",
        vertical ? "w-0 flex-col" : "h-0",
        hidden && "opacity-0",
      )}
    >
      <span className={cn("absolute bg-foreground/15", vertical ? "inset-y-0 left-0 w-px" : "inset-x-0 top-0 h-px")} />
      <span className={cn("absolute bg-foreground/30", vertical ? "top-0 -left-1 h-px w-2" : "-top-1 left-0 h-2 w-px")} />
      <span className={cn("absolute bg-foreground/30", vertical ? "bottom-0 -left-1 h-px w-2" : "-top-1 right-0 h-2 w-px")} />
      <span
        className={cn(
          "relative bg-(--canvas-ground) px-1.5 font-mono text-[0.625rem] leading-none tabular-nums",
          vertical && "-rotate-90",
        )}
      >
        {value}
      </span>
    </div>
  )
}

export function CanvasBoard({
  initial,
  apiBase = "/api/canvas",
  command = "koala-poc-canvas",
}: {
  initial: CanvasState
  apiBase?: string
  command?: string
}) {
  const name = initial.name
  const [state, setState] = React.useState(initial)
  const [tool, setTool] = React.useState<Tool>("move")
  const [selected, setSelected] = React.useState<string | null>(null)
  const [focused, setFocused] = React.useState<string | null>(null)
  const [hovered, setHovered] = React.useState<string | null>(null)
  const onHover = React.useCallback(
    (id: string, inside: boolean) => setHovered((current) => (inside ? id : current === id ? null : current)),
    [],
  )
  const [activeComment, setActiveComment] = React.useState<string | null>(null)
  const [draft, setDraft] = React.useState<CommentDraft | null>(null)
  const [dragArea, setDragArea] = React.useState<(Area & { frameId: string }) | null>(null)
  const [panelOpen, setPanelOpen] = React.useState(false)
  const [showResolved, setShowResolved] = React.useState(false)
  const [commentsHidden, setCommentsHidden] = React.useState(() => loadPref("comments", ["shown", "hidden"] as const, "shown") === "hidden")
  const toggleComments = () =>
    setCommentsHidden((hidden) => {
      savePref("comments", hidden ? "shown" : "hidden")
      return !hidden
    })
  const [scrolls, setScrolls] = React.useState<Record<string, Scroll>>({})
  const [reloadKeys, setReloadKeys] = React.useState<Record<string, number>>({})
  const [view, setView] = React.useState({ width: 0, height: 0 })
  const [panning, setPanning] = React.useState(false)
  const [space, setSpace] = React.useState(false)
  const [connected, setConnected] = React.useState(true)
  const [resize, setResize] = React.useState<Resize | null>(null)
  const [group, setGroup] = React.useState<string[]>([])
  const [asking, setAsking] = React.useState<CanvasRequestKind | null>(null)
  const [inkMode, setInkModeState] = React.useState<InkMode>(() => loadPref("ink-mode", INK_MODES, "pen"))
  const [inkColor, setInkColorState] = React.useState<CanvasInkColor>(() => loadPref("ink-color", INK_COLORS_LIST, "lime"))
  const [inkDraft, setInkDraft] = React.useState<InkStroke | null>(null)
  const [undoStack, setUndoStack] = React.useState<Undo[]>([])
  const [erasing, setErasing] = React.useState<string[]>([])
  // The view mode, the slider's pair ([left, right]) and where its divider sits (0 = all right
  // frame, 1 = all left frame). The mode and the pair live in the canvas state, so an agent can set
  // them and a reload keeps them; the divider stays in the page.
  const [mode, setMode] = React.useState<CanvasViewMode>(initial.view?.mode ?? "canvas")
  const [pairIds, setPairIds] = React.useState<Pair | null>(initial.view?.pair ?? null)
  const [split, setSplit] = React.useState(0.5)
  const [sliding, setSliding] = React.useState(false)
  // Frames whose server doesn't answer, as the canvas server reports it (an older serve can't tell).
  const [down, setDown] = React.useState<Record<string, boolean>>({})
  const probing = React.useRef(true)

  const viewportRef = React.useRef<HTMLDivElement>(null)
  const frameEls = React.useRef(new Map<string, HTMLIFrameElement>())
  const frameCleanups = React.useRef(new Map<string, () => void>())
  const beforeFocus = React.useRef<Camera | null>(null)
  const placedOnce = React.useRef(false)
  const escapeRef = React.useRef<() => void>(() => {})
  const keyRef = React.useRef<(event: KeyboardEvent, fromFrame: boolean) => void>(() => {})
  const interactiveRef = React.useRef(new Set<string>())
  // Frames whose page scrolls under the wheel instead of the canvas panning: the focused one, or
  // both sides of the slider.
  const ownsScrollRef = React.useRef(new Set<string>())
  const modeRef = React.useRef<CanvasViewMode>(mode)
  // Which arrow keys a live frame hands to the canvas, and the slider's scroll sync.
  const frameArrowRef = React.useRef<(id: string, key: string) => boolean>(() => false)
  const scrollSyncRef = React.useRef<(id: string, win: Window) => void>(() => {})
  const beforeMode = React.useRef<Camera | null>(null)
  const sentViews = React.useRef(new Map<string, number>())
  const syncedAt = React.useRef<Record<string, number>>({})
  const applyViewRef = React.useRef<(view: CanvasView | undefined, instant?: boolean) => void>(() => {})
  const selectRef = React.useRef<(id: string, additive: boolean) => void>(() => {})
  const zoomAtRef = React.useRef<(factor: number, sx: number, sy: number) => void>(() => {})
  // Per frame: the page it shows now (pageKey), a page it was sent to (Back, Reload, a comment
  // made on another page), and whether its page is on another origin.
  const [pages, setPages] = React.useState<Record<string, string>>({})
  const [routes, setRoutes] = React.useState<Record<string, string>>({})
  const [foreign, setForeign] = React.useState<Record<string, boolean>>({})
  // The frame just selected by a click keeps its shield for one double-click window, so the second
  // click of a double-click still reaches the shield (Focus) instead of the now-live page.
  const [arming, setArming] = React.useState<string | null>(null)
  const armTimer = React.useRef(0)
  const arm = React.useCallback((id: string) => {
    window.clearTimeout(armTimer.current)
    setArming(id)
    armTimer.current = window.setTimeout(() => setArming(null), DOUBLE_CLICK_MS)
  }, [])
  React.useEffect(() => () => window.clearTimeout(armTimer.current), [])

  const { camera, cameraRef, moving, zoomAt, zoomBy, panBy, flyTo, zoomTargetValue, grid } = useCamera(viewportRef, { x: 0, y: 0, z: 0.25 })
  React.useEffect(() => {
    zoomAtRef.current = zoomAt
  }, [zoomAt])

  const frames = React.useMemo(() => {
    const ordered = [
      ...state.frames.filter((frame) => frame.verdict !== "out"),
      ...state.frames.filter((frame) => frame.verdict === "out").map((frame) => ({ ...frame, row: OUT_ROW })),
    ]
    return resize
      ? ordered.map((frame) => (frame.id === resize.id ? { ...frame, width: resize.width, height: resize.height } : frame))
      : ordered
  }, [resize, state.frames])
  const baseLayout = React.useMemo(() => layoutFrames(frames), [frames])
  /** The slider's pair: the one chosen, or the first two frames of the selected row (or the first row with two). */
  const defaultPair = React.useCallback(
    (row?: string): Pair | null => {
      const rows = baseLayout.rows.map((item) => item.row)
      for (const name of row ? [row, ...rows.filter((item) => item !== row)] : rows) {
        const items = baseLayout.frames.filter((frame) => frame.row === name)
        if (items.length >= 2) return [items[0].id, items[1].id]
      }
      return baseLayout.frames.length >= 2 ? [baseLayout.frames[0].id, baseLayout.frames[1].id] : null
    },
    [baseLayout],
  )
  const validPair = React.useCallback(
    (ids: readonly string[] | null | undefined): ids is Pair =>
      Boolean(ids && ids.length === 2 && ids[0] !== ids[1] && ids.every((id) => baseLayout.frames.some((frame) => frame.id === id))),
    [baseLayout.frames],
  )
  const pair = React.useMemo<Pair | null>(
    () => (validPair(pairIds) ? pairIds : defaultPair(baseLayout.frames.find((frame) => frame.id === selected)?.row)),
    [baseLayout.frames, defaultPair, pairIds, selected, validPair],
  )
  const sliderOn = mode === "slider" && Boolean(pair)
  // In the slider the right frame sits on the left one's spot; every other frame keeps its place
  // (hidden), so going back to the canvas moves nothing and reloads nothing.
  const layout = React.useMemo(() => {
    if (!sliderOn || !pair) return baseLayout
    const left = baseLayout.frames.find((frame) => frame.id === pair[0])!
    return {
      ...baseLayout,
      frames: baseLayout.frames.map((frame) => (frame.id === pair[1] ? { ...frame, left: left.left, top: left.top } : frame)),
    }
  }, [baseLayout, pair, sliderOn])
  const frameById = React.useMemo(() => new Map(layout.frames.map((frame) => [frame.id, frame])), [layout.frames])
  const pairFrames = sliderOn && pair ? ([frameById.get(pair[0])!, frameById.get(pair[1])!] as const) : null
  const pairWidth = pairFrames ? Math.max(pairFrames[0].width, pairFrames[1].width) : 0
  const pairHeight = pairFrames ? Math.max(pairFrames[0].height, pairFrames[1].height) : 0
  /** The divider, in the pair's own pixels from its left edge. */
  const splitX = split * pairWidth
  /** Whether a frame is part of what the current view shows. */
  const shownIn = (id: string | null) =>
    mode === "canvas" ? true : mode === "slider" ? Boolean(id && pair?.includes(id)) : id === focused
  const numberOf = React.useCallback(
    (id: string) => state.comments.findIndex((comment) => comment.id === id) + 1,
    [state.comments],
  )

  /** The page a frame shows now, as pageKey; its variant until the page reports otherwise. */
  const pageOf = React.useCallback(
    (frame: PlacedFrame) => pages[frame.id] ?? pageKey(routes[frame.id] ?? frame.src),
    [pages, routes],
  )
  /** The owner navigated inside the frame: it no longer shows the variant being judged. */
  const driftedOf = React.useCallback(
    (frame: PlacedFrame | undefined) => {
      if (!frame || frame.kind === "image") return false
      const page = pageOf(frame)
      if (page === FOREIGN_PAGE) return !isForeignSrc(frame.src)
      return page !== pageKey(frame.src)
    },
    [pageOf],
  )
  /** The page to record with a comment, drawing or verdict: only when it isn't the variant. */
  const pageTag = React.useCallback(
    (frame: PlacedFrame | undefined) => {
      if (!frame || !driftedOf(frame)) return undefined
      const page = pageOf(frame)
      return page === FOREIGN_PAGE ? undefined : page
    },
    [driftedOf, pageOf],
  )
  /** A mark belongs on the frame only while the frame shows the page it was made on. */
  const showsPage = React.useCallback(
    (frameId: string, url: string | undefined) => {
      const frame = frameById.get(frameId)
      if (!frame) return false
      const page = pageOf(frame)
      const wanted = url ?? pageKey(frame.src)
      if (page === FOREIGN_PAGE && isForeignSrc(frame.src)) return wanted === pageKey(frame.src)
      return wanted === page
    },
    [frameById, pageOf],
  )
  /** Send a frame to a page (null = back to its variant); a remount, so it also reloads. */
  const goTo = React.useCallback((id: string, page: string | null) => {
    setRoutes((prev) => {
      const next = { ...prev }
      if (page) next[id] = page
      else delete next[id]
      return next
    })
    setPages((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })
    setReloadKeys((prev) => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }))
  }, [])

  const inset = React.useCallback(
    (kind: InsetKind = "canvas"): Inset => {
      const tight = kind === "focus" || kind === "single"
      return {
        // The slider has its bar and the two side labels above the pair; One by one its strip below.
        top: kind === "canvas" ? 152 : kind === "slider" ? 116 : 64,
        bottom: kind === "single" ? 156 : 88,
        left: tight ? 32 : 48,
        right: (panelOpen ? 344 : 0) + (tight ? 32 : 48),
      }
    },
    [panelOpen],
  )

  const fitAll = React.useCallback(
    (instant = false) => {
      const box = boundsOf(layout.frames)
      const rect = viewportRef.current?.getBoundingClientRect()
      if (!box || !rect) return
      flyTo(fitCamera(box, rect, inset()), instant)
    },
    [flyTo, inset, layout.frames],
  )

  const fitFrame = React.useCallback(
    (id: string, kind: InsetKind = "canvas", instant = false) => {
      const frame = frameById.get(id)
      const rect = viewportRef.current?.getBoundingClientRect()
      if (!frame || !rect) return
      flyTo(fitCamera({ x: frame.left, y: frame.top, width: frame.width, height: frame.height }, rect, inset(kind), 1), instant)
    },
    [flyTo, frameById, inset],
  )

  /** The slider's pair fills the view: both frames start at the left one's corner. */
  const fitPair = React.useCallback(
    (ids: Pair, instant = false) => {
      const [left, right] = ids.map((id) => baseLayout.frames.find((frame) => frame.id === id))
      const rect = viewportRef.current?.getBoundingClientRect()
      if (!left || !right || !rect) return
      const box = { x: left.left, y: left.top, width: Math.max(left.width, right.width), height: Math.max(left.height, right.height) }
      flyTo(fitCamera(box, rect, inset("slider"), 1), instant)
    },
    [baseLayout.frames, flyTo, inset],
  )

  const focusFrame = React.useCallback(
    (id: string) => {
      if (!focused) beforeFocus.current = cameraRef.current
      setSelected(id)
      setFocused(id)
      setDraft(null)
      setActiveComment(null)
      fitFrame(id, modeRef.current === "single" ? "single" : "focus")
    },
    [cameraRef, fitFrame, focused],
  )

  /** Tell the server (and so the agents) how the owner is looking at the frames. */
  const sendView = React.useCallback(
    (next: CanvasViewMode, ids: Pair | null, frame: string | null) => {
      const key = viewKeyOf(next, ids, frame)
      const stamp = Date.now()
      for (const [sent, at] of sentViews.current) if (stamp - at > VIEW_ECHO_MS) sentViews.current.delete(sent)
      sentViews.current.set(key, stamp)
      // An older `serve` doesn't know the op: the mode still works, it just isn't saved.
      sendOp(apiBase, name, { op: "view", mode: next, pair: ids, frame }).catch(() => {})
    },
    [apiBase, name],
  )

  /**
   * Switch the view. Leaving the canvas remembers its camera (the one before a Focus, if any) and
   * coming back returns to it. `save: false` when the change came from the server.
   */
  const enterMode = React.useCallback(
    (next: CanvasViewMode, options: { pair?: Pair | null; frame?: string | null; instant?: boolean; save?: boolean } = {}) => {
      const { instant = false, save = true } = options
      const current = modeRef.current
      if (current === "canvas" && next !== "canvas") beforeMode.current = beforeFocus.current ?? cameraRef.current
      setDraft(null)
      setActiveComment(null)
      setGroup([])
      let nextPair = validPair(options.pair) ? options.pair : pair
      let nextFrame = options.frame !== undefined ? options.frame : focused
      if (next === "canvas") {
        setFocused(null)
        beforeFocus.current = null
        if (beforeMode.current) flyTo(beforeMode.current, instant)
        else fitAll(instant)
        beforeMode.current = null
      } else if (next === "slider") {
        if (!nextPair) {
          toast("The slider needs two frames")
          return
        }
        setPairIds(nextPair)
        setFocused(null)
        setSelected(null)
        fitPair(nextPair, instant)
      } else {
        const id =
          (nextFrame && frameById.has(nextFrame) ? nextFrame : null) ??
          focused ??
          selected ??
          (current === "slider" ? pair?.[0] : null) ??
          layout.frames[0]?.id ??
          null
        if (!id) {
          toast("There are no frames to show")
          return
        }
        nextFrame = id
        setSelected(id)
        setFocused(id)
        fitFrame(id, "single", instant)
      }
      modeRef.current = next
      setMode(next)
      if (next !== "slider" && !validPair(pairIds)) nextPair = null
      if (save) sendView(next, nextPair ?? null, nextFrame ?? null)
    },
    [cameraRef, fitAll, fitFrame, fitPair, flyTo, focused, frameById, layout.frames, pair, pairIds, selected, sendView, validPair],
  )

  /** The slider moves to the previous or next row that has two frames. */
  const stepRow = React.useCallback(
    (direction: 1 | -1) => {
      const rows = baseLayout.rows
        .map((row) => baseLayout.frames.filter((frame) => frame.row === row.row))
        .filter((items) => items.length >= 2)
      if (!rows.length) return
      const at = rows.findIndex((items) => items.some((frame) => frame.id === pair?.[0]))
      const next = rows[(at + direction + rows.length) % rows.length]
      enterMode("slider", { pair: [next[0].id, next[1].id] })
    },
    [baseLayout, enterMode, pair],
  )

  const exitFocus = React.useCallback(() => {
    setFocused(null)
    if (beforeFocus.current) flyTo(beforeFocus.current)
    beforeFocus.current = null
  }, [flyTo])

  const step = React.useCallback(
    (direction: 1 | -1) => {
      const ids = layout.frames.map((frame) => frame.id)
      if (!ids.length) return
      const from = focused ?? selected
      const index = from ? ids.indexOf(from) : -1
      const next = ids[(index + direction + ids.length) % ids.length]
      if (modeRef.current === "single") {
        focusFrame(next)
        sendView("single", validPair(pairIds) ? pairIds : null, next)
      } else if (focused) focusFrame(next)
      else {
        setSelected(next)
        fitFrame(next)
      }
    },
    [fitFrame, focusFrame, focused, layout.frames, pairIds, selected, sendView, validPair],
  )

  React.useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) => {
      setView({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(el)
    // The camera is the only thing that moves the canvas. `overflow: clip` already forbids scrolling;
    // this catches browsers that still scroll the box to reveal a focused frame, which slid every
    // overlay (pins, the comment layer) away from the frames it belongs to.
    const unscroll = () => {
      if (el.scrollLeft || el.scrollTop) el.scrollTo(0, 0)
    }
    el.addEventListener("scroll", unscroll)
    return () => {
      observer.disconnect()
      el.removeEventListener("scroll", unscroll)
    }
  }, [])

  React.useEffect(() => {
    if (placedOnce.current || !view.width) return
    placedOnce.current = true
    let saved: Camera | null = null
    try {
      const stored = localStorage.getItem(`koala-canvas:${name}:camera`)
      if (stored) {
        const camera = JSON.parse(stored) as Camera
        if ([camera.x, camera.y, camera.z].every(Number.isFinite)) saved = camera
      }
    } catch {}
    const start = initial.view
    if (start && start.mode !== "canvas") {
      // Opened straight in Slider or One by one: the canvas camera waits for the way back.
      beforeMode.current = saved
      applyViewRef.current(start, true)
      return
    }
    if (saved) flyTo(saved, true)
    else fitAll(true)
  }, [fitAll, flyTo, initial.view, name, view.width])

  React.useLayoutEffect(() => {
    applyViewRef.current = (next, instant = false) => {
      const target = next ?? { mode: "canvas" as const, updatedAt: "" }
      enterMode(target.mode, {
        pair: target.pair ?? null,
        frame: target.frame ?? null,
        instant,
        save: false,
      })
      if (target.pair) setPairIds(target.pair)
    }
  })

  React.useEffect(() => {
    if (!placedOnce.current) return
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(`koala-canvas:${name}:camera`, JSON.stringify(camera))
      } catch {}
    }, 400)
    return () => clearTimeout(timer)
  }, [apiBase, camera, name])

  const lastContext = React.useRef({ selection: "", viewport: "" })
  const lastViewKey = React.useRef(viewKeyOf(initial.view?.mode ?? "canvas", initial.view?.pair, initial.view?.frame))

  React.useEffect(() => {
    const timer = setTimeout(() => {
      const viewport = { x: Math.round(camera.x), y: Math.round(camera.y), zoom: Math.round(camera.z * 1000) / 1000 }
      const key = JSON.stringify(viewport)
      if (document.hidden || key === lastContext.current.viewport) return
      lastContext.current.viewport = key
      sendOp(apiBase, name, { op: "context", viewport }).catch(() => {})
    }, 1500)
    return () => clearTimeout(timer)
  }, [apiBase, camera, name])

  React.useEffect(() => {
    const send = () => {
      let theme: string | null = null
      try {
        theme = localStorage.getItem("theme")
      } catch {}
      if (!theme || theme === "system") theme = scheme.matches ? "dark" : "light"
      sendOp(apiBase, name, { op: "context", theme }).catch(() => {})
    }
    const scheme = window.matchMedia("(prefers-color-scheme: dark)")
    send()
    window.addEventListener("storage", send)
    scheme.addEventListener("change", send)
    return () => {
      window.removeEventListener("storage", send)
      scheme.removeEventListener("change", send)
    }
  }, [apiBase, name])

  React.useEffect(() => {
    const key = JSON.stringify([selected, focused])
    if (key === lastContext.current.selection) return
    lastContext.current.selection = key
    sendOp(apiBase, name, { op: "context", selected, focused }).catch(() => {})
  }, [apiBase, focused, name, selected])

  React.useEffect(() => {
    const source = new EventSource(`${apiBase}/stream?c=${encodeURIComponent(name)}`)
    source.onmessage = (event) => {
      try {
        const next = JSON.parse(event.data) as CanvasState
        const ids = new Set(next.frames.map((frame) => frame.id))
        const comments = new Set(next.comments.map((comment) => comment.id))
        setState(next)
        setConnected(true)
        setSelected((current) => (current && ids.has(current) ? current : null))
        setFocused((current) => (current && ids.has(current) ? current : null))
        setActiveComment((current) => (current && comments.has(current) ? current : null))
        setGroup((current) => current.filter((id) => ids.has(id)))
        // A view set elsewhere (an agent's `view` command) is followed; the echo of one this page
        // just sent is not, or stepping quickly would jump back to an older frame.
        const key = viewKeyOf(next.view?.mode ?? "canvas", next.view?.pair, next.view?.frame)
        if (key !== lastViewKey.current) {
          lastViewKey.current = key
          const sent = sentViews.current.get(key)
          if (!sent || Date.now() - sent > VIEW_ECHO_MS) applyViewRef.current(next.view)
        }
      } catch {}
    }
    source.onerror = () => setConnected(false)
    source.onopen = () => setConnected(true)
    return () => source.close()
  }, [apiBase, name])

  React.useEffect(
    () => () => {
      for (const cleanup of frameCleanups.current.values()) cleanup()
    },
    [],
  )

  const onFrameLoad = React.useCallback((id: string, element: HTMLIFrameElement) => {
    frameEls.current.set(id, element)
    frameCleanups.current.get(id)?.()
    frameCleanups.current.delete(id)
    const win = element.contentWindow
    if (!win) return
    // A page on another origin can't be listened to: no wheel, keys or focus hand-back, so it never
    // goes live on selection (it falls back to the shield and Focus) and its URL is unknown.
    let href: string
    try {
      href = win.location.href
    } catch {
      setForeign((prev) => (prev[id] ? prev : { ...prev, [id]: true }))
      setPages((prev) => ({ ...prev, [id]: FOREIGN_PAGE }))
      return
    }
    setForeign((prev) => (prev[id] ? { ...prev, [id]: false } : prev))
    setPages((prev) => ({ ...prev, [id]: pageKey(href) }))
    try {
      let raf = 0
      const onScroll = () => {
        scrollSyncRef.current(id, win)
        cancelAnimationFrame(raf)
        raf = requestAnimationFrame(() => setScrolls((prev) => ({ ...prev, [id]: { x: win.scrollX, y: win.scrollY } })))
      }
      // Client-side navigation (pushState) fires no load, so the URL is tracked from the history.
      const onRoute = () => {
        try {
          const next = pageKey(win.location.href)
          setPages((prev) => (prev[id] === next ? prev : { ...prev, [id]: next }))
        } catch {}
      }
      const history = win.history
      const push = history.pushState
      const replace = history.replaceState
      history.pushState = function (...args: Parameters<History["pushState"]>) {
        push.apply(this, args)
        onRoute()
      }
      history.replaceState = function (...args: Parameters<History["replaceState"]>) {
        replace.apply(this, args)
        onRoute()
      }
      // Keystrokes inside a frame never reach the canvas window, so the canvas's own keys are taken
      // back unless the page is using them: typing, a menu or listbox (typeahead, arrows), or a key
      // the page already handled. Esc is the page's first when it closed one of its layers (Radix
      // prevents default then), so closing a menu inside the frame no longer drops the selection.
      const onKey = (event: KeyboardEvent) => {
        if (event.defaultPrevented) return
        const key = event.key.toLowerCase()
        if (key === "escape") {
          event.preventDefault()
          keyRef.current(event, true)
          return
        }
        if (isTyping(event.target) || inWidget(event.target) || event.altKey) return
        const mod = event.metaKey || event.ctrlKey
        const take = mod
          ? MOD_KEYS.has(key) && !event.shiftKey
          : FRAME_KEYS.has(key) ||
            (key === "b" && modeRef.current === "slider") ||
            (event.shiftKey && (event.code === "Digit1" || event.code === "Digit2")) ||
            (ARROW_KEYS.has(event.key) && frameArrowRef.current(id, event.key))
        if (!take) return
        event.preventDefault()
        keyRef.current(event, true)
      }
      // Only the live frame may hold the keyboard. A frame that grabs focus on its own (autofocus,
      // a hot reload) hands it straight back.
      const onFocusIn = () => {
        if (interactiveRef.current.has(id)) return
        if (document.activeElement === element) reclaimFocus()
      }
      const toCanvas = (clientX: number, clientY: number) => {
        const rect = element.getBoundingClientRect()
        const scale = rect.width / (win.innerWidth || rect.width)
        return { x: rect.left + clientX * scale, y: rect.top + clientY * scale }
      }
      // A live frame that is only selected must not trap the wheel: the canvas keeps panning and
      // zooming over it, same as over a dead frame. Only a focused frame (or a side of the slider)
      // scrolls its own page, and a pinch or Ctrl/Cmd-wheel always zooms the canvas (never the
      // browser). Capture phase, so a
      // carousel or map that stops the wheel on its own can't take the canvas's pan away.
      const onWheel = (event: WheelEvent) => {
        const zoom = event.ctrlKey || event.metaKey
        if (!zoom && ownsScrollRef.current.has(id)) return
        const viewport = viewportRef.current
        if (!viewport) return
        event.preventDefault()
        event.stopPropagation()
        const at = toCanvas(event.clientX, event.clientY)
        viewport.dispatchEvent(
          new WheelEvent("wheel", {
            deltaX: event.deltaX,
            deltaY: event.deltaY,
            deltaMode: event.deltaMode,
            ctrlKey: event.ctrlKey,
            metaKey: event.metaKey,
            shiftKey: event.shiftKey,
            clientX: at.x,
            clientY: at.y,
            bubbles: true,
            cancelable: true,
          }),
        )
      }
      // Safari pinches with gesture events, not Ctrl-wheel: they zoom the canvas too.
      let gestureBase = 1
      const onGestureStart = (event: Event) => {
        event.preventDefault()
        gestureBase = 1
      }
      const onGestureChange = (event: Event) => {
        event.preventDefault()
        const gesture = event as Event & { scale: number; clientX: number; clientY: number }
        const viewport = viewportRef.current?.getBoundingClientRect()
        if (!viewport) return
        const at = toCanvas(gesture.clientX, gesture.clientY)
        zoomAtRef.current(gesture.scale / gestureBase, at.x - viewport.left, at.y - viewport.top)
        gestureBase = gesture.scale
      }
      // A modifier always means the canvas, never the page (a Shift-click on a link would open a
      // window): Shift adds the frame to the selection, any other modifier just keeps it selected.
      // In Focus the page gets them, for Cmd-click to open a link in a new tab.
      const onModifiedPress = (event: MouseEvent) => {
        if (!(event.shiftKey || event.metaKey || event.ctrlKey || event.altKey)) return
        if (ownsScrollRef.current.has(id)) return
        event.preventDefault()
        event.stopImmediatePropagation()
        if (event.type === "click") selectRef.current(id, event.shiftKey)
      }
      const listeners: [string, EventListener, AddEventListenerOptions | boolean][] = [
        ["scroll", onScroll, { passive: true }],
        ["popstate", onRoute, false],
        ["hashchange", onRoute, false],
        ["wheel", onWheel as EventListener, { capture: true, passive: false }],
        ["gesturestart", onGestureStart, { capture: true, passive: false }],
        ["gesturechange", onGestureChange, { capture: true, passive: false }],
        ["pointerdown", onModifiedPress as EventListener, true],
        ["mousedown", onModifiedPress as EventListener, true],
        ["click", onModifiedPress as EventListener, true],
        ["keydown", onKey as EventListener, false],
        ["focusin", onFocusIn, false],
      ]
      for (const [type, listener, options] of listeners) win.addEventListener(type, listener, options)
      onFocusIn()
      setScrolls((prev) => ({ ...prev, [id]: { x: win.scrollX, y: win.scrollY } }))
      frameCleanups.current.set(id, () => {
        try {
          for (const [type, listener, options] of listeners) win.removeEventListener(type, listener, options)
          history.pushState = push
          history.replaceState = replace
        } catch {}
      })
    } catch (error) {
      console.warn(`[canvas] could not listen to frame "${id}"`, error)
    }
  }, [])

  const placeDraft = React.useCallback(
    (frame: PlacedFrame, area: Area) => {
      const scroll = scrolls[frame.id] ?? { x: 0, y: 0 }
      const probeX = area.x + (area.width ?? 0) / 2
      const probeY = area.y + (area.height ?? 0) / 2
      let target
      try {
        const doc = frameEls.current.get(frame.id)?.contentDocument
        if (doc && frame.kind !== "image") target = describeTarget(doc, probeX, probeY)
      } catch {}
      setActiveComment(null)
      setSelected(frame.id)
      setDraft({ frameId: frame.id, ...area, scrollX: scroll.x, scrollY: scroll.y, target, url: pageTag(frame) })
    },
    [pageTag, scrolls],
  )

  /** Screen → canvas coordinates, frozen at the camera of the moment the gesture starts. */
  const worldMapper = () => {
    const rect = viewportRef.current!.getBoundingClientRect()
    const cam = cameraRef.current
    return (clientX: number, clientY: number): [number, number] => [
      (clientX - rect.left - cam.x) / cam.z,
      (clientY - rect.top - cam.y) / cam.z,
    ]
  }

  const frameAt = (x: number, y: number) => {
    const inside = (frame: PlacedFrame) =>
      x >= frame.left && x <= frame.left + frame.width && y >= frame.top && y <= frame.top + frame.height
    // In the slider a comment or a drawing belongs to the side under the pointer.
    if (pairFrames) {
      const [left, right] = pairFrames
      const side = x - left.left < splitX ? left : right
      return inside(side) ? side : undefined
    }
    return layout.frames.findLast((frame) => shownIn(frame.id) && inside(frame))
  }

  /**
   * Comment and Draw run on one layer laid over every frame, hit-tested against the layout instead
   * of each frame's DOM. A click there can't fall into an iframe, a focused frame's page, a resize
   * handle or a stale per-frame shield, so one click always places the comment.
   */
  const startCapture = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || space) return
    event.preventDefault()
    event.stopPropagation()
    reclaimFocus()
    if (tool === "draw") startInk(event)
    else startComment(event)
  }

  const startComment = (event: React.PointerEvent<HTMLDivElement>) => {
    const toWorld = worldMapper()
    const [wx, wy] = toWorld(event.clientX, event.clientY)
    const frame = frameAt(wx, wy)
    if (!frame) {
      setDraft(null)
      setActiveComment(null)
      return
    }
    const el = event.currentTarget
    const toLocal = (clientX: number, clientY: number) => {
      const [x, y] = toWorld(clientX, clientY)
      return {
        x: Math.min(frame.width, Math.max(0, x - frame.left)),
        y: Math.min(frame.height, Math.max(0, y - frame.top)),
      }
    }
    const start = toLocal(event.clientX, event.clientY)
    const startClient = { x: event.clientX, y: event.clientY }
    const between = (end: { x: number; y: number }): Area => ({
      x: Math.min(start.x, end.x),
      y: Math.min(start.y, end.y),
      width: Math.abs(end.x - start.x),
      height: Math.abs(end.y - start.y),
    })
    const dragged = (next: PointerEvent) =>
      Math.abs(next.clientX - startClient.x) > DRAG_THRESHOLD || Math.abs(next.clientY - startClient.y) > DRAG_THRESHOLD
    try {
      el.setPointerCapture(event.pointerId)
    } catch {}
    setDraft(null)
    setActiveComment(null)
    let isArea = false
    const move = (next: PointerEvent) => {
      if (!isArea && !dragged(next)) return
      isArea = true
      setDragArea({ frameId: frame.id, ...between(toLocal(next.clientX, next.clientY)) })
    }
    const up = (next: PointerEvent) => {
      el.removeEventListener("pointermove", move)
      el.removeEventListener("pointerup", up)
      el.removeEventListener("pointercancel", cancel)
      setDragArea(null)
      placeDraft(frame, isArea ? between(toLocal(next.clientX, next.clientY)) : start)
    }
    const cancel = () => {
      el.removeEventListener("pointermove", move)
      el.removeEventListener("pointerup", up)
      el.removeEventListener("pointercancel", cancel)
      setDragArea(null)
    }
    el.addEventListener("pointermove", move)
    el.addEventListener("pointerup", up)
    el.addEventListener("pointercancel", cancel)
  }

  const drawings = React.useMemo(() => state.drawings ?? [], [state.drawings])

  const pushUndo = (entry: Undo) => setUndoStack((stack) => [...stack.slice(-49), entry])

  const removeDrawings = (ids: string[], remember = true) => {
    if (!ids.length) return
    const gone = drawings.filter((drawing) => ids.includes(drawing.id))
    setState((prev) => ({ ...prev, drawings: (prev.drawings ?? []).filter((item) => !ids.includes(item.id)) }))
    if (remember && gone.length) pushUndo({ kind: "removed", drawings: gone })
    run(() => sendOp(apiBase, name, { op: "drawing.delete", ids }))
  }

  const addDrawing = async (stroke: Omit<InkStroke, "id">, target?: CanvasDrawing["target"]) => {
    const response = await sendOp(apiBase, name, { op: "drawing.add", ...stroke, target })
    return response.id ?? null
  }

  const undo = () => {
    const last = undoStack.at(-1)
    if (!last) return
    setUndoStack((stack) => stack.slice(0, -1))
    if (last.kind === "added") removeDrawings(last.ids, false)
    else
      run(async () => {
        for (const drawing of last.drawings) {
          const { id: _id, bounds: _bounds, author: _author, createdAt: _at, target, ...stroke } = drawing
          await addDrawing(stroke, target)
        }
      })
  }

  const clearDrawings = () => {
    const ids = drawings.map((drawing) => drawing.id)
    if (!ids.length) return
    removeDrawings(ids)
    toast(`Cleared ${ids.length} ${ids.length === 1 ? "drawing" : "drawings"}`, {
      action: { label: "Undo", onClick: () => undoRef.current() },
    })
  }
  const undoRef = React.useRef(undo)
  React.useLayoutEffect(() => {
    undoRef.current = undo
  })

  const startInk = (event: React.PointerEvent<HTMLDivElement>) => {
    const el = event.currentTarget
    const toWorld = worldMapper()
    const zoom = cameraRef.current.z
    try {
      el.setPointerCapture(event.pointerId)
    } catch {}
    setDraft(null)
    setActiveComment(null)
    const listen = (move: (next: PointerEvent) => void, up: (next: PointerEvent) => void) => {
      const done = (next: PointerEvent) => {
        el.removeEventListener("pointermove", move)
        el.removeEventListener("pointerup", done)
        el.removeEventListener("pointercancel", cancel)
        up(next)
      }
      const cancel = () => {
        el.removeEventListener("pointermove", move)
        el.removeEventListener("pointerup", done)
        el.removeEventListener("pointercancel", cancel)
        setInkDraft(null)
        setErasing([])
      }
      el.addEventListener("pointermove", move)
      el.addEventListener("pointerup", done)
      el.addEventListener("pointercancel", cancel)
    }

    if (inkMode === "eraser") {
      const hit = new Set<string>()
      const sweep = (clientX: number, clientY: number) => {
        const world = toWorld(clientX, clientY)
        let changed = false
        for (const drawing of drawings) {
          if (hit.has(drawing.id)) continue
          const frame = drawing.frameId ? frameById.get(drawing.frameId) : undefined
          const offset = inkOffset(drawing, frame, drawing.frameId ? scrolls[drawing.frameId] : undefined)
          if (inkHit(drawing, world, offset, 8 / zoom)) {
            hit.add(drawing.id)
            changed = true
          }
        }
        if (changed) setErasing([...hit])
      }
      sweep(event.clientX, event.clientY)
      listen(
        (next) => sweep(next.clientX, next.clientY),
        () => {
          setErasing([])
          removeDrawings([...hit])
        },
      )
      return
    }

    const tool = inkMode
    const freehand = tool === "pen" || tool === "marker"
    const start = toWorld(event.clientX, event.clientY)
    // An arrow belongs to what it points at; everything else to where it starts.
    let frame = frameAt(start[0], start[1])
    const scrollOf = (id?: string) => (id ? (scrolls[id] ?? { x: 0, y: 0 }) : { x: 0, y: 0 })
    const local = (world: [number, number], anchor = frame): [number, number] =>
      anchor ? [world[0] - anchor.left, world[1] - anchor.top] : world
    const size = INK_SCREEN_SIZE[tool] / zoom
    let world: [number, number][] = [start]
    const draftOf = (anchor = frame): InkStroke => ({
      id: "ink-draft",
      tool,
      color: inkColor,
      size,
      frameId: anchor?.id ?? null,
      points: world.map((point) => local(point, anchor)),
      scrollX: scrollOf(anchor?.id).x,
      scrollY: scrollOf(anchor?.id).y,
      url: pageTag(anchor),
    })
    setInkDraft(draftOf())
    listen(
      (next) => {
        const point = toWorld(next.clientX, next.clientY)
        if (freehand) {
          const last = world[world.length - 1]
          if (Math.hypot(point[0] - last[0], point[1] - last[1]) < 1.5 / zoom) return
          world = [...world, point]
        } else {
          let end = point
          if (next.shiftKey && tool !== "arrow") {
            const side = Math.max(Math.abs(point[0] - start[0]), Math.abs(point[1] - start[1]))
            end = [start[0] + Math.sign(point[0] - start[0] || 1) * side, start[1] + Math.sign(point[1] - start[1] || 1) * side]
          }
          world = [start, end]
        }
        setInkDraft(draftOf())
      },
      () => {
        setInkDraft(null)
        const end = world[world.length - 1]
        const tiny = Math.hypot(end[0] - start[0], end[1] - start[1]) < 4 / zoom
        if (!freehand && tiny) return
        if (tool === "arrow") frame = frameAt(end[0], end[1]) ?? frame
        const stroke = draftOf()
        const { id: _draftId, ...body } = stroke
        let target: CanvasDrawing["target"]
        if (frame && frame.kind !== "image") {
          const xs = stroke.points.map((point) => point[0])
          const ys = stroke.points.map((point) => point[1])
          const probe =
            tool === "arrow"
              ? stroke.points[1]
              : [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2]
          try {
            const doc = frameEls.current.get(frame.id)?.contentDocument
            if (doc) target = describeTarget(doc, probe[0], probe[1])
          } catch {}
        }
        const temp = `ink-${Date.now()}`
        const optimistic: CanvasDrawing = {
          ...body,
          id: temp,
          bounds: { x: 0, y: 0, width: 0, height: 0 },
          author: "owner",
          createdAt: new Date().toISOString(),
        }
        setState((prev) => ({ ...prev, drawings: [...(prev.drawings ?? []), optimistic] }))
        run(async () => {
          const id = await addDrawing(body, target)
          if (id) pushUndo({ kind: "added", ids: [id] })
        })
      },
    )
  }

  const changeTool = React.useCallback((next: Tool) => {
    setTool(next)
    if (next !== "move") reclaimFocus()
  }, [])

  const setInkMode = (mode: InkMode) => {
    setInkModeState(mode)
    savePref("ink-mode", mode)
  }

  const setInkColor = (color: CanvasInkColor) => {
    setInkColorState(color)
    savePref("ink-color", color)
    if (inkMode === "eraser") setInkMode("pen")
  }

  const escape = React.useCallback(() => {
    if (draft) setDraft(null)
    else if (activeComment) setActiveComment(null)
    else if (mode !== "canvas") {
      if (tool !== "move") setTool("move")
      else if (mode === "slider" && selected) setSelected(null)
      else enterMode("canvas")
    } else if (focused) exitFocus()
    else if (tool !== "move") setTool("move")
    else if (group.length) setGroup([])
    else if (selected) setSelected(null)
  }, [activeComment, draft, enterMode, exitFocus, focused, group.length, mode, selected, tool])

  const mixIds = React.useMemo(() => (group.length >= 2 ? group : []), [group])
  const targetIds = React.useMemo(
    () => (mixIds.length ? mixIds : (focused ?? selected) ? [(focused ?? selected)!] : []),
    [focused, mixIds, selected],
  )

  const run = React.useCallback(async (task: () => Promise<unknown>) => {
    try {
      await task()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }, [])

  const setVerdict = React.useCallback(
    (ids: string[], verdict: CanvasVerdict | null) => {
      if (!ids.length) return
      const url = ids.length === 1 ? pageTag(frameById.get(ids[0])) : undefined
      setState((prev) => ({
        ...prev,
        frames: prev.frames.map((frame) => {
          if (!ids.includes(frame.id)) return frame
          const next = { ...frame }
          if (verdict) next.verdict = verdict
          else delete next.verdict
          if (verdict && url) next.verdictUrl = url
          else delete next.verdictUrl
          return next
        }),
      }))
      run(() => sendOp(apiBase, name, { op: "frame.verdict", ids, verdict, url }))
    },
    [apiBase, frameById, name, pageTag, run],
  )

  const toggleVerdict = React.useCallback(
    (ids: string[], verdict: CanvasVerdict) => {
      const same = ids.every((id) => state.frames.find((frame) => frame.id === id)?.verdict === verdict)
      setVerdict(ids, same ? null : verdict)
    },
    [setVerdict, state.frames],
  )

  const ask = (kind: CanvasRequestKind, ids: string[], text: string) =>
    run(async () => {
      if (kind === "decide") setVerdict(ids, "pick")
      await sendOp(apiBase, name, { op: "request.add", kind, frameIds: ids, text })
      if (kind === "mix") setGroup([])
      setPanelOpen(true)
    })

  /** Two frames in canvas order: the earlier one (usually "before") on the left. */
  const inOrder = (ids: string[]): Pair => {
    const order = baseLayout.frames.map((frame) => frame.id)
    const [left, right] = [...ids].sort((a, b) => order.indexOf(a) - order.indexOf(b))
    return [left, right]
  }
  /** The divider jumps to one side: all of one frame, then all of the other. */
  const flip = () => setSplit((current) => (current >= 0.5 ? 0 : 1))

  const selectFrame = (id: string, additive: boolean) => {
    if (additive) {
      setGroup((current) => {
        const base = current.length ? current : selected && selected !== id ? [selected] : []
        return base.includes(id) ? base.filter((item) => item !== id) : [...base, id]
      })
    } else setGroup([])
    setSelected(id)
    setActiveComment(null)
  }

  React.useEffect(() => {
    escapeRef.current = escape
  }, [escape])

  React.useLayoutEffect(() => {
    selectRef.current = (id, additive) => {
      if (additive) selectFrame(id, true)
    }
  })

  React.useLayoutEffect(() => {
    keyRef.current = (event: KeyboardEvent, fromFrame: boolean) => {
      if (event.key === "Escape") {
        if (fromFrame || !isTyping(event.target) || draft) escape()
        return
      }
      if (!fromFrame && isTyping(event.target)) return
      const mod = event.metaKey || event.ctrlKey
      const key = event.key.toLowerCase()
      if (!fromFrame && event.code === "Space" && !event.repeat) {
        setSpace(true)
        event.preventDefault()
        return
      }
      if (!mod && !event.altKey && !event.shiftKey && (key === "s" || key === "o")) {
        const target = key === "s" ? "slider" : "single"
        if (mode === target) enterMode("canvas")
        else if (target === "slider" && group.length === 2) enterMode("slider", { pair: inOrder(group) })
        else if (target === "slider" && mode === "canvas" && (focused ?? selected))
          enterMode("slider", { pair: validPair(pairIds) && pairIds.includes((focused ?? selected)!) ? pairIds : defaultPair(frameById.get((focused ?? selected)!)?.row) })
        else enterMode(target)
        return
      }
      if (mode === "slider" && !mod) {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault()
          const delta = (event.shiftKey ? SPLIT_STEP * 5 : SPLIT_STEP) * (event.key === "ArrowLeft" ? -1 : 1)
          setSplit((current) => Math.min(1, Math.max(0, Math.round((current + delta) * 100) / 100)))
          return
        }
        if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          event.preventDefault()
          stepRow(event.key === "ArrowUp" ? -1 : 1)
          return
        }
        if (key === "b") {
          flip()
          return
        }
        if (key === "f" || event.key === "Enter") {
          if (selected) enterMode("single", { frame: selected })
          return
        }
      }
      if (mode === "single" && (key === "f" || event.key === "Enter")) return
      if (mod && key === "z" && !event.shiftKey) {
        if (!undoStack.length) return
        event.preventDefault()
        undo()
        return
      }
      if (tool === "draw" && !mod && !event.shiftKey && INK_MODE_KEYS[key]) {
        setInkMode(INK_MODE_KEYS[key])
        return
      }
      if (mod && (event.key === "=" || event.key === "+")) {
        event.preventDefault()
        zoomBy(ZOOM_STEP)
      } else if (mod && event.key === "-") {
        event.preventDefault()
        zoomBy(1 / ZOOM_STEP)
      } else if (mod && event.key === "0") {
        event.preventDefault()
        zoomBy(1 / zoomTargetValue())
      } else if (mod) {
        return
      } else if (event.shiftKey && event.code === "Digit1") {
        fitAll()
      } else if (event.shiftKey && event.code === "Digit2") {
        if (selected) fitFrame(selected)
      } else if (VERDICT_KEY[event.key.toLowerCase()] && targetIds.length) {
        toggleVerdict(targetIds, VERDICT_KEY[event.key.toLowerCase()])
      } else if (key === "v") {
        changeTool("move")
      } else if (event.shiftKey && key === "c") {
        toggleComments()
      } else if (key === "c") {
        changeTool("comment")
      } else if (key === "d") {
        changeTool("draw")
      } else if ((key === "f" || event.key === "Enter") && selected) {
        if (focused) exitFocus()
        else focusFrame(selected)
      } else if (event.key === "ArrowRight" || event.key === "ArrowDown") {
        event.preventDefault()
        step(1)
      } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
        event.preventDefault()
        step(-1)
      }
    }
  })

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => keyRef.current(event, false)
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === "Space") setSpace(false)
    }
    // A Space released in another window (or after alt-tab) never sends keyup here; without this the
    // canvas stayed in pan mode and swallowed every comment click.
    const release = () => setSpace(false)
    window.addEventListener("keydown", onKeyDown)
    window.addEventListener("keyup", onKeyUp)
    window.addEventListener("blur", release)
    document.addEventListener("visibilitychange", release)
    return () => {
      window.removeEventListener("keydown", onKeyDown)
      window.removeEventListener("keyup", onKeyUp)
      window.removeEventListener("blur", release)
      document.removeEventListener("visibilitychange", release)
    }
  }, [])

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    if (!event.currentTarget.contains(target)) return
    if (target.closest("[data-canvas-pin]")) return
    const onFrame = Boolean(target.closest("[data-frame]"))
    const wantsPan = event.button === 1 || space || (event.button === 0 && !onFrame && !target.closest("[data-canvas-label]"))
    if (!wantsPan) return
    event.preventDefault()
    const el = event.currentTarget
    try {
      el.setPointerCapture(event.pointerId)
    } catch {}
    let lastX = event.clientX
    let lastY = event.clientY
    let moved = false
    setPanning(true)
    const move = (next: PointerEvent) => {
      if (!next.buttons) {
        up()
        return
      }
      const dx = next.clientX - lastX
      const dy = next.clientY - lastY
      if (Math.abs(dx) + Math.abs(dy) > 0) moved = true
      lastX = next.clientX
      lastY = next.clientY
      panBy(dx, dy)
    }
    const up = () => {
      setPanning(false)
      el.removeEventListener("pointermove", move)
      el.removeEventListener("pointerup", up)
      el.removeEventListener("pointercancel", up)
      if (!moved && !onFrame && event.button === 0 && !space) {
        setSelected(null)
        setGroup([])
        setDraft(null)
        setActiveComment(null)
      }
    }
    el.addEventListener("pointermove", move)
    el.addEventListener("pointerup", up)
    el.addEventListener("pointercancel", up)
  }

  const z = camera.z
  const firstRow = layout.rows[0]?.row
  const labelsFit = ROW_GAP * z > 76
  const framesLabeled = (row: string) => labelsFit || row === firstRow
  const rowLabeled = (row: string) => ROW_GAP * z > 34 || row === firstRow
  const toScreen = (x: number, y: number) => ({ left: camera.x + x * z, top: camera.y + y * z })

  const localOf = (comment: CanvasComment | CommentDraft) => {
    const frame = frameById.get(comment.frameId)
    if (!frame) return null
    const scroll = scrolls[comment.frameId] ?? { x: 0, y: 0 }
    return { frame, x: comment.x + comment.scrollX - scroll.x, y: comment.y + comment.scrollY - scroll.y }
  }

  const pinPosition = (comment: CanvasComment | CommentDraft) => {
    const local = localOf(comment)
    if (!local) return null
    const { frame } = local
    const right = local.x + (comment.width ?? 0)
    const bottom = local.y + (comment.height ?? 0)
    if (right < 0 || bottom < 0 || local.x > frame.width || local.y > frame.height) return null
    return toScreen(frame.left + Math.max(0, local.x), frame.top + Math.max(0, local.y))
  }

  const areaRect = (comment: Area & { frameId: string; scrollX?: number; scrollY?: number }) => {
    if (!comment.width || !comment.height) return null
    const frame = frameById.get(comment.frameId)
    if (!frame) return null
    const scroll = comment.scrollX === undefined ? { x: 0, y: 0 } : (scrolls[comment.frameId] ?? { x: 0, y: 0 })
    const x0 = Math.max(0, comment.x + (comment.scrollX ?? 0) - scroll.x)
    const y0 = Math.max(0, comment.y + (comment.scrollY ?? 0) - scroll.y)
    const x1 = Math.min(frame.width, comment.x + (comment.scrollX ?? 0) - scroll.x + comment.width)
    const y1 = Math.min(frame.height, comment.y + (comment.scrollY ?? 0) - scroll.y + comment.height)
    if (x1 <= x0 || y1 <= y0) return null
    const at = toScreen(frame.left + x0, frame.top + y0)
    return { ...at, width: (x1 - x0) * z, height: (y1 - y0) * z }
  }

  const renderArea = (
    key: string,
    comment: Area & { frameId: string; scrollX?: number; scrollY?: number },
    tone: "active" | "open" | "answered" | "resolved",
  ) => {
    const rect = areaRect(comment)
    if (!rect) return null
    return (
      <div
        key={key}
        aria-hidden
        style={rect}
        className={cn(
          "absolute transition-[background-color,border-color] duration-fast ease-out",
          tone === "active" && "rounded-[3px] border-2 border-dashed border-brand bg-brand/12",
          tone === "open" && "rounded-[3px] border-[1.5px] border-dashed border-brand bg-brand/8",
          tone === "answered" && "rounded-[3px] border border-dashed border-brand/35",
          tone === "resolved" && "rounded-[3px] border border-dashed border-foreground/30",
        )}
      />
    )
  }

  const commitSize = (size: Resize) => {
    setState((prev) => ({
      ...prev,
      frames: prev.frames.map((item) =>
        item.id === size.id ? { ...item, width: size.width, height: size.height } : item,
      ),
    }))
    run(() => sendOp(apiBase, name, { op: "frame.resize", ...size }))
  }

  const resetSize = (frame: PlacedFrame, edge: Edge) => {
    const width = edge === "y" ? frame.width : (frame.originalWidth ?? frame.width)
    const height = edge === "x" ? frame.height : (frame.originalHeight ?? frame.height)
    if (width === frame.width && height === frame.height) return
    commitSize({ id: frame.id, width, height })
  }

  const startResize = (frame: PlacedFrame, edge: Edge, event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const el = event.currentTarget
    try {
      el.setPointerCapture(event.pointerId)
    } catch {}
    const startX = event.clientX
    const startY = event.clientY
    const base = { width: frame.width, height: frame.height }
    const zoom = camera.z
    let current: Resize = { id: frame.id, ...base }
    setSelected(frame.id)
    setDraft(null)
    setActiveComment(null)
    setResize(current)
    const move = (next: PointerEvent) => {
      if (!next.buttons) {
        up()
        return
      }
      let width = edge === "y" ? base.width : base.width + (next.clientX - startX) / zoom
      const height = edge === "x" ? base.height : base.height + (next.clientY - startY) / zoom
      if (edge !== "y" && !next.altKey) width = snapWidth(width, 10 / zoom)
      current = { id: frame.id, ...clampFrameSize(width, height) }
      setResize(current)
    }
    const up = () => {
      el.removeEventListener("pointermove", move)
      el.removeEventListener("pointerup", up)
      el.removeEventListener("pointercancel", up)
      setResize(null)
      if (current.width === base.width && current.height === base.height) return
      commitSize(current)
    }
    el.addEventListener("pointermove", move)
    el.addEventListener("pointerup", up)
    el.addEventListener("pointercancel", up)
  }

  const hereOf = (frame: PlacedFrame) => {
    const page = pageOf(frame)
    return page === FOREIGN_PAGE ? (routes[frame.id] ?? frame.src) : page
  }
  const reload = (id: string) => {
    const frame = frameById.get(id)
    if (frame) goTo(id, driftedOf(frame) ? hereOf(frame) : null)
  }
  const openFrame = (id: string) => {
    const frame = frameById.get(id)
    if (frame) window.open(frame.kind === "image" ? frame.src : hereOf(frame), "_blank", "noopener")
  }

  const visibleComments = state.comments.filter((comment) => showResolved || !comment.resolved)
  /** In the slider a frame shows only its own side of the divider, and so do its marks. */
  const onItsSide = (frameId: string, x: number) =>
    !pairFrames || (frameId === pairFrames[0].id ? x <= splitX : frameId === pairFrames[1].id ? x >= splitX : false)
  const pinnedComments = visibleComments.filter(
    (comment) =>
      !commentsHidden &&
      shownIn(comment.frameId) &&
      showsPage(comment.frameId, comment.url) &&
      onItsSide(comment.frameId, comment.x + comment.scrollX - (scrolls[comment.frameId]?.x ?? 0)),
  )
  const openCount = state.comments.filter((comment) => !comment.resolved).length
  const asked = (state.requests ?? []).filter((request) => request.status === "open")
  const decisionOf = (row: string) => (state.decisions ?? []).filter((decision) => decision.row === row).at(-1)
  const titleOf = (id: string) => frameById.get(id)?.title ?? id
  const groupVerdict = (ids: string[]) => {
    const first = frameById.get(ids[0])?.verdict ?? null
    return ids.every((id) => (frameById.get(id)?.verdict ?? null) === first) ? first : null
  }
  /** Bring a frame into view from the panel: in One by one it becomes the frame shown; the slider gives way to the canvas unless the frame is one of its sides. */
  const reveal = (id: string) => {
    if (mode === "single") {
      focusFrame(id)
      sendView("single", validPair(pairIds) ? pairIds : null, id)
      return false
    }
    if (mode === "slider") {
      if (pair?.includes(id)) {
        setSelected(id)
        return false
      }
      enterMode("canvas", { instant: true })
    }
    return true
  }
  const pickRequest = (request: CanvasRequest) => {
    const first = request.frameIds[0]
    if (!first || !frameById.has(first)) return
    if (!reveal(first)) return
    setGroup(request.frameIds.length > 1 ? request.frameIds : [])
    setSelected(first)
    fitFrame(first)
  }
  const contextFrame = (focused ?? selected) ? frameById.get((focused ?? selected)!) : undefined
  const contextIndex = contextFrame ? layout.frames.findIndex((frame) => frame.id === contextFrame.id) + 1 : 0
  const contextDrifted = driftedOf(contextFrame)
  const contextPage = contextFrame && contextDrifted ? (pageOf(contextFrame) === FOREIGN_PAGE ? "Another site" : pageOf(contextFrame)) : ""
  const cursor = panning ? "cursor-grabbing" : space ? "cursor-grab" : tool !== "move" ? "cursor-crosshair" : "cursor-default"
  // The frame whose page takes the pointer: the focused one, or the one selected alone (a group
  // selection stays on the canvas so Shift-click keeps adding frames).
  // In the slider both sides are live at once: the divider decides which one the pointer reaches.
  const liveId = focused ?? (selected && !group.length ? selected : null)
  const calm = tool === "move" && !space && !resize && !sliding
  const interactiveId = mode === "canvas" && liveId && liveId !== arming && calm ? liveId : mode === "single" && calm ? focused : null
  const interactiveIds = React.useMemo(
    () => (mode === "slider" && pairFrames ? (calm ? pairFrames.map((frame) => frame.id) : []) : interactiveId ? [interactiveId] : []),
    [calm, interactiveId, mode, pairFrames],
  )
  const interactiveKey = interactiveIds.join(" ")
  React.useEffect(() => {
    const live = new Set(interactiveKey ? interactiveKey.split(" ") : [])
    interactiveRef.current = live
    // A frame that stops being live (One by one stepped past it) gives the keyboard back.
    const active = document.activeElement
    const holder = [...frameEls.current].find(([, element]) => element === active)?.[0]
    if (!interactiveKey || (active instanceof HTMLIFrameElement && (!holder || !live.has(holder)))) reclaimFocus()
  }, [interactiveKey])
  // Only the frames near the view hold a page; one the owner works in or navigated never parks.
  const pinnedFrames = [
    ...interactiveIds,
    ...(focused ? [focused] : []),
    ...(selected ? [selected] : []),
    ...group,
    ...(resize ? [resize.id] : []),
    ...(mode === "slider" && pair ? pair : []),
    ...layout.frames.filter((frame) => driftedOf(frame)).map((frame) => frame.id),
  ]
  const { live: liveFrames, loaded: frameLoaded } = useLiveFrames({
    frames: layout.frames,
    camera,
    view,
    pinned: [...new Set(pinnedFrames)].sort(),
    hold: mode !== "canvas",
    moving,
  })
  React.useEffect(() => {
    // A parked frame's page is gone: drop its listeners and the scroll its pins were placed on.
    const parked = [...frameEls.current.keys()].filter((id) => !liveFrames.has(id))
    if (!parked.length) return
    for (const id of parked) {
      frameCleanups.current.get(id)?.()
      frameCleanups.current.delete(id)
      frameEls.current.delete(id)
    }
    setScrolls((prev) => {
      const next = { ...prev }
      for (const id of parked) delete next[id]
      return next
    })
  }, [liveFrames])
  const onLiveFrameLoad = React.useCallback(
    (id: string, element: HTMLIFrameElement) => {
      frameLoaded(id)
      onFrameLoad(id, element)
    },
    [frameLoaded, onFrameLoad],
  )
  const ownsScrollKey = mode === "slider" && pair ? pair.join(" ") : (focused ?? "")
  React.useLayoutEffect(() => {
    ownsScrollRef.current = new Set(ownsScrollKey ? ownsScrollKey.split(" ") : [])
    modeRef.current = mode
  }, [mode, ownsScrollKey])
  React.useLayoutEffect(() => {
    // From a live frame's page: in the slider every arrow is the canvas's (the divider, the rows);
    // One by one takes ←/→ to step and leaves ↑/↓ to scroll the page; a focused frame keeps them
    // all; a frame that is only selected hands them all to the canvas.
    frameArrowRef.current = (id, key) => {
      if (mode === "slider") return true
      if (mode === "single") return key === "ArrowLeft" || key === "ArrowRight"
      return focused !== id
    }
    // Both sides of the slider scroll together. A page on another origin can't be read or moved, so
    // its side scrolls alone (the bar says so).
    scrollSyncRef.current = (id, win) => {
      if (mode !== "slider" || !pair?.includes(id)) return
      const now = performance.now()
      if (now - (syncedAt.current[id] ?? 0) < 120) return
      const other = pair[0] === id ? pair[1] : pair[0]
      try {
        const target = frameEls.current.get(other)?.contentWindow
        if (!target || (Math.abs(target.scrollX - win.scrollX) < 1 && Math.abs(target.scrollY - win.scrollY) < 1)) return
        syncedAt.current[other] = now
        target.scrollTo({ left: win.scrollX, top: win.scrollY, behavior: "instant" })
      } catch {}
    }
  })

  // Ask the canvas server, every few seconds, whether each live frame's server still answers. A frame
  // that comes back reloads on its own; one that stays down shows a placeholder, not a black page.
  const probeKey = JSON.stringify(
    state.frames.filter((frame) => frame.kind !== "image").map((frame) => [frame.id, routes[frame.id] ?? frame.src]),
  )
  const downRef = React.useRef(down)
  downRef.current = down
  const probeFrames = React.useCallback(
    async (only?: string) => {
      if (!probing.current) return
      const list = (JSON.parse(probeKey) as [string, string][]).filter(([id]) => !only || id === only)
      const results = await Promise.all(
        list.map(async ([id, src]): Promise<[string, boolean | null]> => {
          const kind = /^https?:/i.test(src) ? "url" : "route"
          try {
            const response = await fetch(`${apiBase}/probe?kind=${kind}&src=${encodeURIComponent(src)}`)
            if (response.status === 404) {
              probing.current = false
              return [id, null]
            }
            const body = (await response.json()) as { answering?: unknown }
            return [id, typeof body.answering === "boolean" ? !body.answering : null]
          } catch {
            return [id, null]
          }
        }),
      )
      const before = downRef.current
      const next = { ...before }
      const revived: string[] = []
      for (const [id, isDown] of results) {
        if (isDown === null || Boolean(before[id]) === isDown) continue
        if (isDown) next[id] = true
        else {
          delete next[id]
          revived.push(id)
        }
      }
      if (results.some(([id, isDown]) => isDown !== null && Boolean(before[id]) !== isDown)) setDown(next)
      if (revived.length) setReloadKeys((prev) => Object.fromEntries([...Object.entries(prev), ...revived.map((id) => [id, (prev[id] ?? 0) + 1])]))
    },
    [apiBase, probeKey],
  )
  React.useEffect(() => {
    probeFrames()
    const timer = window.setInterval(() => {
      if (!document.hidden) probeFrames()
    }, 8000)
    return () => window.clearInterval(timer)
  }, [probeFrames])
  const retryFrame = React.useCallback(
    (id: string) => {
      setReloadKeys((prev) => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }))
      probeFrames(id)
    },
    [probeFrames],
  )

  const pairLeft = sliderOn ? pair?.[0] : undefined
  const pairRight = sliderOn ? pair?.[1] : undefined
  React.useEffect(() => {
    // A new pair starts with the right side at the left one's scroll.
    if (!pairLeft || !pairRight) return
    try {
      const from = frameEls.current.get(pairLeft)?.contentWindow
      const to = frameEls.current.get(pairRight)?.contentWindow
      if (!from || !to) return
      syncedAt.current[pairRight] = performance.now()
      to.scrollTo({ left: from.scrollX, top: from.scrollY, behavior: "instant" })
    } catch {}
  }, [pairLeft, pairRight])

  React.useEffect(() => {
    // One by one always shows a frame, even after the one it showed was removed.
    if (mode === "single" && !focused && layout.frames[0]) setFocused(layout.frames[0].id)
  }, [focused, layout.frames, mode])

  const strokes: InkStroke[] = [
    ...drawings.filter(
      (drawing) =>
        !erasing.includes(drawing.id) &&
        (drawing.frameId ? shownIn(drawing.frameId) && showsPage(drawing.frameId, drawing.url) : mode === "canvas"),
    ),
    ...(inkDraft ? [inkDraft] : []),
  ]

  return (
    <div className="fixed inset-0 overflow-clip bg-(--canvas-ground) text-foreground antialiased [--canvas-ground:color-mix(in_oklab,var(--background),var(--foreground)_2%)] [--canvas-stroke:color-mix(in_oklab,var(--foreground)_10%,transparent)] [--grid-major:color-mix(in_oklab,var(--foreground)_7%,transparent)]">
      <div
        ref={viewportRef}
        onPointerDown={onPointerDown}
        onAuxClick={(event) => event.button === 1 && event.preventDefault()}
        className={cn("absolute inset-0 touch-none select-none overflow-clip", cursor)}
        style={{
          backgroundImage: [
            "linear-gradient(to right, var(--grid-major) 1px, transparent 1px)",
            "linear-gradient(to bottom, var(--grid-major) 1px, transparent 1px)",
            "linear-gradient(to right, var(--grid-minor) 1px, transparent 1px)",
            "linear-gradient(to bottom, var(--grid-minor) 1px, transparent 1px)",
          ].join(", "),
          backgroundSize: [grid * 4, grid * 4, grid, grid].map((size) => `${size}px ${size}px`).join(", "),
          backgroundPosition: `${camera.x}px ${camera.y}px`,
          ["--grid-minor" as string]: `color-mix(in oklab, var(--foreground) ${Math.round(Math.min(1, Math.max(0, (z - 0.06) / 0.24)) * 35) / 10}%, transparent)`,
        }}
      >
        <div
          className="absolute top-0 left-0 origin-top-left"
          style={{ transform: `translate(${camera.x}px, ${camera.y}px) scale(${z})`, willChange: moving ? "transform" : undefined }}
        >
          {layout.frames.map((frame) => {
            // Live: the page under the pointer takes the clicks. A focused frame always; a selected one
            // too (its toolbar is up, so the next click works inside: a link navigates in the frame).
            // An image has nothing to work, so a merely selected one keeps its shield for double-click.
            // A page on another origin can't hand the wheel or keys back, so it stays behind its shield.
            // The slider's sides are live even on another origin: their wheel is theirs anyway.
            const interactive =
              interactiveIds.includes(frame.id) &&
              (focused === frame.id || mode === "slider" || (frame.kind !== "image" && !foreign[frame.id]))
            const side = pairFrames ? pairFrames.findIndex((item) => item.id === frame.id) : -1
            return (
              <FrameView
                key={frame.id}
                frame={frame}
                src={routes[frame.id] ?? frame.src}
                interactive={interactive}
                dimmed={Boolean(mode === "canvas" && focused && focused !== frame.id)}
                out={mode === "canvas" && frame.verdict === "out"}
                hidden={!shownIn(frame.id)}
                above={side === 1}
                down={Boolean(down[frame.id])}
                parked={frame.kind !== "image" && !liveFrames.has(frame.id)}
                onRetry={retryFrame}
                clip={
                  side === 0
                    ? `inset(0 ${Math.max(0, frame.width - splitX)}px 0 0)`
                    : side === 1
                      ? `inset(0 0 0 ${Math.min(frame.width, splitX)}px)`
                      : undefined
                }
                lifted={selected === frame.id || group.includes(frame.id)}
                reloadKey={reloadKeys[frame.id] ?? 0}
                onFrameLoad={onLiveFrameLoad}
                onHover={onHover}
                shield={
                  <div
                    className={cn("absolute inset-0", space ? "cursor-grab" : "cursor-pointer")}
                    onClick={(event) => {
                      if (space || tool !== "move") return
                      if (!event.shiftKey) arm(frame.id)
                      selectFrame(frame.id, event.shiftKey)
                    }}
                    onDoubleClick={() => tool === "move" && focusFrame(frame.id)}
                  />
                }
              />
            )
          })}
          {/* Above the slider's right side, which stacks over the left one. */}
          <div className={cn("absolute top-0 left-0 z-[2]", commentsHidden && tool !== "draw" && "hidden")}>
          <InkLayer
            strokes={strokes}
            frameById={frameById}
            scrolls={scrolls}
            focused={mode === "canvas" ? focused : null}
            clips={
              pairFrames
                ? {
                    [pairFrames[0].id]: { x: pairFrames[0].left, y: pairFrames[0].top, width: Math.min(splitX, pairFrames[0].width), height: pairFrames[0].height },
                    [pairFrames[1].id]: { x: pairFrames[1].left + splitX, y: pairFrames[1].top, width: Math.max(0, pairFrames[1].width - splitX), height: pairFrames[1].height },
                  }
                : undefined
            }
          />
          </div>
        </div>

        {tool !== "move" && !space && (
          <div
            data-canvas-capture={tool}
            aria-hidden
            onPointerDown={startCapture}
            className={cn("absolute inset-0", cursor)}
          />
        )}

        <div className="pointer-events-none absolute inset-0">
          {mode === "canvas" && (layout.rows.length > 1 || (layout.rows[0] && layout.rows[0].row !== "Frames"))
            ? layout.rows.map((row, index) => {
                const at = toScreen(row.left, row.top)
                const decision = decisionOf(row.row)
                return (
                  <div
                    key={row.row}
                    style={{ left: at.left, top: at.top - (framesLabeled(row.row) ? ROW_LABEL_GAP : DIM_GAP) }}
                    className={cn(
                      "absolute flex -translate-y-full items-baseline gap-2.5 text-base font-semibold tracking-tight whitespace-nowrap text-foreground transition-opacity duration-base ease-out",
                      (focused || !rowLabeled(row.row)) && "opacity-0",
                    )}
                  >
                    <span className="rounded-md bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-xs font-medium text-muted-foreground tabular-nums ring-1 ring-(--canvas-stroke)">{String(index + 1).padStart(2, "0")}</span>
                    {row.row}
                    {decision && (
                      <span className="flex min-w-0 items-baseline gap-2 text-sm font-normal tracking-normal text-muted-foreground">
                        <span aria-hidden>·</span>
                        {decision.winner ? `Chose ${titleOf(decision.winner)}` : "Decided"}
                        <span className="max-w-[40ch] truncate">{decision.why}</span>
                      </span>
                    )}
                  </div>
                )
              })
            : null}

          {layout.frames.map((frame) => {
            if (mode === "slider" || !shownIn(frame.id)) return null
            const at = toScreen(frame.left, frame.top)
            const width = frame.width * z
            const isSelected = selected === frame.id || group.includes(frame.id)
            const isHovered = hovered === frame.id && !isSelected
            const resizing = resize?.id === frame.id
            const openHere = state.comments.filter((comment) => comment.frameId === frame.id && !comment.resolved).length
            const showDims = width > 56
            const rowFrames = layout.frames.filter((item) => item.row === frame.row)
            const showHeight =
              showDims && frame.height * z > 96 && (rowFrames[0]?.id === frame.id || rowFrames[0]?.height !== frame.height)
            return (
              <React.Fragment key={frame.id}>
                <button
                  type="button"
                  data-canvas-label=""
                  onClick={(event) => selectFrame(frame.id, event.shiftKey)}
                  onDoubleClick={() => focusFrame(frame.id)}
                  style={{ left: at.left, top: at.top - (showDims ? LABEL_GAP : DIM_GAP), maxWidth: Math.max(width, 24) }}
                  className={cn(
                    "pointer-events-auto absolute flex -translate-y-full cursor-pointer items-center gap-2 truncate text-left text-sm font-medium outline-none",
                    "transition-[color,opacity] duration-fast ease-out focus-visible:underline",
                    isSelected ? "text-foreground" : "text-muted-foreground hover:text-foreground",
                    focused && focused !== frame.id && "opacity-0",
                    !focused && !isSelected && !framesLabeled(frame.row) && "pointer-events-none opacity-0",
                  )}
                >
                  {frame.verdict && <VerdictMark verdict={frame.verdict} />}
                  <span className={cn("truncate", frame.verdict === "out" && "text-muted-foreground/70 line-through decoration-muted-foreground/50")}>
                    {frame.title}
                  </span>
                  {driftedOf(frame) && (
                    <span aria-label="Showing another page than the variant" className="size-1.5 shrink-0 rounded-full bg-warning" />
                  )}
                  {frame.frozen && width > 160 && <span className="shrink-0 text-xs text-muted-foreground/70">Frozen</span>}
                  {openHere > 0 && width > 120 && (
                    <span className="flex h-4 shrink-0 items-center gap-0.5 rounded-full bg-brand px-1.5 text-[0.625rem] font-semibold text-brand-foreground tabular-nums">
                      <ChatCircle weight="bold" className="size-2.5" aria-hidden />
                      {openHere}
                    </span>
                  )}
                </button>
                {showDims && (
                  <Dimension
                    left={at.left}
                    top={at.top - DIM_GAP}
                    length={width}
                    value={frame.width}
                    hidden={Boolean(focused ? focused !== frame.id : !framesLabeled(frame.row) && !isSelected)}
                  />
                )}
                {showHeight && (
                  <Dimension
                    vertical
                    left={at.left - DIM_GAP}
                    top={at.top}
                    length={frame.height * z}
                    value={frame.height}
                    hidden={Boolean(focused ? focused !== frame.id : !framesLabeled(frame.row) && !isSelected)}
                  />
                )}
                {(isSelected || isHovered) && (
                  <div
                    aria-hidden
                    style={{ left: at.left, top: at.top, width, height: frame.height * z }}
                    className={cn("absolute", isSelected ? "rounded-[3px] ring-2 ring-brand" : "rounded-[3px] ring-1 ring-foreground/30")}
                  />
                )}
                {(isSelected || isHovered || resizing) &&
                  tool === "move" &&
                  !space &&
                  !(focused && focused !== frame.id) &&
                  (["x", "y", "xy"] as const).map((edge) => {
                    const height = frame.height * z
                    const box =
                      edge === "x"
                        ? { left: at.left + width - 6, top: at.top, width: 12, height }
                        : edge === "y"
                          ? { left: at.left, top: at.top + height - 6, width, height: 12 }
                          : { left: at.left + width - 10, top: at.top + height - 10, width: 20, height: 20 }
                    return (
                      <div
                        key={edge}
                        data-canvas-handle={edge}
                        style={box}
                        title="Drag to resize · double-click to reset"
                        onPointerDown={(event) => startResize(frame, edge, event)}
                        onDoubleClick={(event) => {
                          event.stopPropagation()
                          resetSize(frame, edge)
                        }}
                        onPointerEnter={() => setHovered(frame.id)}
                        onPointerLeave={() => !resize && setHovered((current) => (current === frame.id ? null : current))}
                        className={cn(
                          "group/handle pointer-events-auto absolute flex touch-none items-center justify-center",
                          edge === "x" ? "cursor-ew-resize" : edge === "y" ? "cursor-ns-resize" : "cursor-nwse-resize",
                        )}
                      >
                        <span
                          className={cn(
                            "bg-brand shadow-sm ring-1 ring-brand-foreground/40 transition-[opacity,scale] duration-fast ease-out",
                            edge === "x" && "h-7 w-1 rounded-full group-hover/handle:scale-y-125",
                            edge === "y" && "h-1 w-7 rounded-full group-hover/handle:scale-x-125",
                            edge === "xy" && "size-2.5 rounded-[2px]",
                            !isSelected && !resizing && "opacity-60",
                          )}
                        />
                      </div>
                    )
                  })}
                {resizing && (
                  <div
                    aria-hidden
                    style={{ left: at.left + width, top: at.top + frame.height * z + 16 }}
                    className="absolute flex -translate-x-full items-center gap-1.5 rounded-md bg-popover px-2 py-1 font-mono text-[0.6875rem] leading-none whitespace-nowrap text-popover-foreground shadow-lg ring-1 ring-(--canvas-stroke) tabular-nums"
                  >
                    <span className="font-medium">
                      {frame.width} × {frame.height}
                    </span>
                    <span className="rounded-sm bg-brand px-1 py-0.5 text-brand-foreground uppercase">{breakpointOf(frame.width)}</span>
                  </div>
                )}
              </React.Fragment>
            )
          })}

          {pairFrames &&
            pairFrames.map((frame, index) => {
              const at = toScreen(pairFrames[0].left + (index === 0 ? 0 : pairWidth), pairFrames[0].top)
              const isSelected = selected === frame.id
              return (
                <button
                  key={`side-${frame.id}`}
                  type="button"
                  data-canvas-label=""
                  onClick={() => {
                    setSelected(isSelected ? null : frame.id)
                    setActiveComment(null)
                  }}
                  style={{ left: at.left, top: at.top - DIM_GAP, maxWidth: Math.max(120, (pairWidth * z) / 2 - 8) }}
                  className={cn(
                    "pointer-events-auto absolute flex -translate-y-full cursor-pointer items-center gap-2 truncate rounded-sm px-1.5 py-0.5 text-sm font-medium outline-none",
                    "transition-[color,background-color] duration-fast ease-out focus-visible:ring-2 focus-visible:ring-brand",
                    index === 1 && "-translate-x-full",
                    isSelected ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {frame.verdict && <VerdictMark verdict={frame.verdict} />}
                  <span className={cn("truncate", frame.verdict === "out" && "line-through decoration-muted-foreground/50")}>{frame.title}</span>
                </button>
              )
            })}
          {pairFrames && (
            <SliderDivider
              left={toScreen(pairFrames[0].left + splitX, 0).left}
              top={toScreen(0, pairFrames[0].top).top}
              height={pairHeight * z}
              viewHeight={view.height}
              split={split}
              onDragChange={(dragging) => {
                setSliding(dragging)
                if (dragging) reclaimFocus()
              }}
              onDrag={(clientX) => {
                const rect = viewportRef.current?.getBoundingClientRect()
                if (!rect || !pairWidth) return
                const x = (clientX - rect.left - cameraRef.current.x) / cameraRef.current.z - pairFrames[0].left
                setSplit(Math.min(1, Math.max(0, x / pairWidth)))
              }}
            />
          )}

          {pinnedComments.map((comment) =>
            renderArea(
              `area-${comment.id}`,
              comment,
              activeComment === comment.id ? "active" : comment.resolved ? "resolved" : isAnswered(comment) ? "answered" : "open",
            ),
          )}
          {draft && renderArea("area-draft", draft, "active")}
          {dragArea && renderArea("area-drag", dragArea, "active")}

          {pinnedComments.map((comment) => {
            const at = pinPosition(comment)
            if (!at) return null
            return (
              <CommentPin
                key={comment.id}
                comment={comment}
                number={numberOf(comment.id)}
                left={at.left}
                top={at.top}
                active={activeComment === comment.id}
                onOpenChange={(open) => {
                  setDraft(null)
                  setActiveComment(open ? comment.id : null)
                  if (open) setSelected(comment.frameId)
                }}
                onReply={(text) => run(() => sendOp(apiBase, name, { op: "comment.reply", id: comment.id, text }))}
                onResolve={(resolved) =>
                  run(async () => {
                    await sendOp(apiBase, name, { op: "comment.resolve", id: comment.id, resolved })
                    if (resolved && !showResolved) setActiveComment(null)
                  })
                }
                onDelete={() =>
                  run(async () => {
                    await sendOp(apiBase, name, { op: "comment.delete", id: comment.id })
                    setActiveComment(null)
                  })
                }
              />
            )
          })}

          {draft &&
            (() => {
              const at = pinPosition(draft)
              if (!at) return null
              return (
                <DraftPin
                  key={`${draft.frameId}-${draft.x}-${draft.y}`}
                  left={at.left}
                  top={at.top}
                  number={state.comments.length + 1}
                  onCancel={() => setDraft(null)}
                  onSubmit={(text) =>
                    run(async () => {
                      await sendOp(apiBase, name, { op: "comment.add", ...draft, text })
                      setDraft(null)
                      setPanelOpen(true)
                    })
                  }
                />
              )
            })()}
        </div>

        {layout.frames.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center p-6">
            <EmptyNote className="max-w-md" title="Nothing on this canvas yet">
              Ask an agent to add a variant, or run{" "}
              <code className="font-mono text-sm text-foreground">
                {command} add --route /… --title …
              </code>
            </EmptyNote>
          </div>
        )}
      </div>

      <header className="pointer-events-none absolute top-4 left-5 z-10 flex max-w-[calc(100%-2.5rem)] flex-col gap-0.5">
        <h1 className="flex items-center gap-2 truncate text-base font-semibold tracking-tight text-foreground">
          <span aria-hidden className="size-2 shrink-0 rounded-full bg-brand shadow-[0_0_0_3px_color-mix(in_oklab,var(--brand)_22%,transparent)]" />
          {state.title}
        </h1>
        <p className="pl-4 text-sm whitespace-nowrap text-muted-foreground tabular-nums">
          {state.frames.length} {state.frames.length === 1 ? "frame" : "frames"}
          {openCount > 0 && ` · ${openCount} open`}
          {asked.length > 0 && ` · ${asked.length} asked`}
          {!connected && " · offline"}
        </p>
      </header>

      <ViewSwitch
        mode={mode}
        onChange={(next) => {
          if (next === "slider" && group.length === 2) enterMode("slider", { pair: inOrder(group) })
          else enterMode(next)
        }}
        className={cn("absolute top-3 z-20 transition-[right] duration-base ease-out", panelOpen ? "right-[calc(20rem+1.5rem)]" : "right-3")}
      />

      <div className="pointer-events-none absolute top-3 left-1/2 z-10 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 flex-col items-center gap-2 *:pointer-events-auto">
      {pairFrames && pair && (
        <Toolbar aria-label="Slider" className="max-w-full">
          <ToolbarButton tooltip="Previous row" shortcut="↑" onClick={() => stepRow(-1)}>
            <CaretUp weight="bold" />
          </ToolbarButton>
          <ToolbarButton tooltip="Next row" shortcut="↓" onClick={() => stepRow(1)}>
            <CaretDown weight="bold" />
          </ToolbarButton>
          <ToolbarSeparator />
          <FramePicker frames={baseLayout.frames} value={pair[0]} exclude={pair[1]} label="Left" onPick={(id) => enterMode("slider", { pair: [id, pair[1]] })}>
            <PickerButton tooltip="Left side" title={pairFrames[0].title} />
          </FramePicker>
          <ToolbarButton tooltip="Swap sides" onClick={() => enterMode("slider", { pair: [pair[1], pair[0]] })}>
            <ArrowsLeftRight weight="bold" />
          </ToolbarButton>
          <FramePicker frames={baseLayout.frames} value={pair[1]} exclude={pair[0]} label="Right" onPick={(id) => enterMode("slider", { pair: [pair[0], id] })}>
            <PickerButton tooltip="Right side" title={pairFrames[1].title} />
          </FramePicker>
          <ToolbarSeparator />
          <ToolbarButton tooltip={split >= 0.5 ? "Show all of the right" : "Show all of the left"} shortcut="B" className="w-auto px-2 text-xs font-medium tabular-nums" onClick={flip}>
            {Math.round(split * 100)} / {100 - Math.round(split * 100)}
          </ToolbarButton>
          {(pairFrames[0].width !== pairFrames[1].width || pairFrames[0].height !== pairFrames[1].height) && (
            <span
              title={`${pairFrames[0].width} × ${pairFrames[0].height} and ${pairFrames[1].width} × ${pairFrames[1].height}: both start at the top-left corner`}
              className="flex items-center gap-1.5 px-1.5 text-xs whitespace-nowrap text-muted-foreground"
            >
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning" />
              Different sizes, aligned top-left
            </span>
          )}
          {(foreign[pair[0]] || foreign[pair[1]]) && (
            <span
              title="A page on another origin can't be read or scrolled from the canvas, so its side scrolls on its own. Serve both through the canvas to keep them in step."
              className="flex items-center gap-1.5 px-1.5 text-xs whitespace-nowrap text-muted-foreground"
            >
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-muted-foreground/60" />
              Scroll not synced
            </span>
          )}
        </Toolbar>
      )}
      {mixIds.length >= 2 ? (
        <Toolbar aria-label="Selection" className="max-w-full">
          <ToolbarTitle className="tabular-nums">{mixIds.length} frames</ToolbarTitle>
          <ToolbarSeparator />
          <VerdictGroup value={groupVerdict(mixIds)} onChange={(verdict) => setVerdict(mixIds, verdict)} />
          <ToolbarSeparator />
          <RequestButton
            kind="mix"
            names={mixIds.map(titleOf)}
            open={asking === "mix"}
            onOpenChange={(open) => setAsking(open ? "mix" : null)}
            onSubmit={(text) => ask("mix", mixIds, text)}
          />
          {mixIds.length === 2 && (
            <ToolbarButton tooltip="Compare in the slider" shortcut="S" onClick={() => enterMode("slider", { pair: inOrder(mixIds) })}>
              <SquareSplitHorizontal weight="bold" />
            </ToolbarButton>
          )}
          <ToolbarButton tooltip="Clear selection" shortcut="Esc" onClick={() => setGroup([])}>
            <X weight="bold" />
          </ToolbarButton>
        </Toolbar>
      ) : contextFrame && (
        <Toolbar aria-label="Frame" className="max-w-full">
          {focused && (
            <ToolbarButton tooltip="Previous" shortcut="←" onClick={() => step(-1)}>
              <CaretLeft weight="bold" />
            </ToolbarButton>
          )}
          <ToolbarTitle className="max-w-72">{contextFrame.title}</ToolbarTitle>
          {contextDrifted ? (
            <span
              title={contextPage}
              className="flex max-w-48 min-w-0 items-center gap-1.5 pr-1.5 text-xs whitespace-nowrap text-muted-foreground"
            >
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning" />
              <span className="truncate">{contextPage}</span>
            </span>
          ) : (
            <span className="pr-1.5 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
              {focused ? `${contextIndex} / ${layout.frames.length}` : `${contextFrame.width} × ${contextFrame.height}`}
            </span>
          )}
          {focused && (
            <ToolbarButton tooltip="Next" shortcut="→" onClick={() => step(1)}>
              <CaretRight weight="bold" />
            </ToolbarButton>
          )}
          <ToolbarSeparator />
          {contextDrifted && (
            <ToolbarButton tooltip="Back to the variant" onClick={() => goTo(contextFrame.id, null)}>
              <ArrowUUpLeft weight="bold" />
            </ToolbarButton>
          )}
          {contextFrame.kind !== "image" && (
            <ToolbarButton tooltip="Reload" onClick={() => reload(contextFrame.id)}>
              <ArrowClockwise weight="bold" />
            </ToolbarButton>
          )}
          <ToolbarButton tooltip="Open in a new tab" onClick={() => openFrame(contextFrame.id)}>
            <ArrowSquareOut weight="bold" />
          </ToolbarButton>
          {mode === "canvas" && baseLayout.frames.length >= 2 && (
            <FramePicker
              frames={baseLayout.frames}
              exclude={contextFrame.id}
              label="Compare with"
              onPick={(id) => enterMode("slider", { pair: inOrder([contextFrame.id, id]) })}
            >
              <ToolbarButton tooltip="Compare with…">
                <SquareSplitHorizontal weight="bold" />
              </ToolbarButton>
            </FramePicker>
          )}
          {mode === "single" ? (
            <ToolbarButton tooltip="Back to the canvas" shortcut="Esc" onClick={() => enterMode("canvas")}>
              <CornersIn weight="bold" />
            </ToolbarButton>
          ) : mode === "slider" ? (
            <ToolbarButton tooltip={VIEW_LABEL.single} shortcut="F" onClick={() => enterMode("single", { frame: contextFrame.id })}>
              <Slideshow weight="bold" />
            </ToolbarButton>
          ) : focused ? (
            <ToolbarButton tooltip="Exit focus" shortcut="Esc" onClick={exitFocus}>
              <CornersIn weight="bold" />
            </ToolbarButton>
          ) : (
            <ToolbarButton tooltip="Focus" shortcut="F" onClick={() => focusFrame(contextFrame.id)}>
              <CornersOut weight="bold" />
            </ToolbarButton>
          )}
          <ToolbarSeparator />
          <VerdictGroup value={contextFrame.verdict ?? null} onChange={(verdict) => setVerdict([contextFrame.id], verdict)} />
          <ToolbarSeparator />
          <RequestButton
            kind="more"
            names={[contextFrame.title]}
            open={asking === "more"}
            onOpenChange={(open) => setAsking(open ? "more" : null)}
            onSubmit={(text) => ask("more", [contextFrame.id], text)}
          />
          <RequestButton
            kind="decide"
            names={[contextFrame.title]}
            open={asking === "decide"}
            onOpenChange={(open) => setAsking(open ? "decide" : null)}
            onSubmit={(text) => ask("decide", [contextFrame.id], text)}
          />
        </Toolbar>
      )}
      </div>

      {mode === "single" && (
        <FilmStrip
          frames={baseLayout.frames}
          current={focused}
          onPick={(id) => {
            focusFrame(id)
            sendView("single", validPair(pairIds) ? pairIds : null, id)
          }}
          className={cn("absolute left-1/2 z-10 -translate-x-1/2", tool === "draw" ? "bottom-28" : "bottom-17")}
        />
      )}

      <Toolbar
        aria-label="Tools"
        className="absolute bottom-4 left-1/2 z-10 max-w-[calc(100%-1.5rem)] -translate-x-1/2"
      >
        <ToolbarToggleGroup
          type="single"
          value={tool}
          onValueChange={(value) => value && changeTool(value as Tool)}
          aria-label="Tool"
        >
          <ToolbarToggleItem value="move" tooltip="Move" shortcut="V" aria-label="Move">
            <Cursor weight="bold" />
          </ToolbarToggleItem>
          <ToolbarToggleItem value="comment" tooltip="Comment" shortcut="C" aria-label="Comment">
            <ChatCircle weight="bold" />
          </ToolbarToggleItem>
          <ToolbarToggleItem value="draw" tooltip="Draw" shortcut="D" aria-label="Draw">
            <PencilSimple weight="bold" />
          </ToolbarToggleItem>
        </ToolbarToggleGroup>
        <ToolbarSeparator />
        <ToolbarButton tooltip="Zoom out" shortcut="Ctrl −" onClick={() => zoomBy(1 / ZOOM_STEP)}>
          <Minus weight="bold" />
        </ToolbarButton>
        <ToolbarButton
          tooltip="Zoom to 100%"
          shortcut="Ctrl 0"
          className="w-14 text-xs font-medium tabular-nums"
          onClick={() => zoomBy(1 / zoomTargetValue())}
        >
          {Math.round(z * 100)}%
        </ToolbarButton>
        <ToolbarButton tooltip="Zoom in" shortcut="Ctrl +" onClick={() => zoomBy(ZOOM_STEP)}>
          <Plus weight="bold" />
        </ToolbarButton>
        <ToolbarButton tooltip="Fit all frames" shortcut="⇧1" onClick={() => fitAll()}>
          <FrameCorners weight="bold" />
        </ToolbarButton>
        <ToolbarSeparator />
        <ToolbarButton
          tooltip={commentsHidden ? "Show comments and drawings" : "Hide comments and drawings"}
          shortcut="⇧C"
          pressed={commentsHidden}
          onClick={toggleComments}
        >
          {commentsHidden ? <EyeSlash weight="bold" /> : <Eye weight="bold" />}
        </ToolbarButton>
        <ToolbarButton
          tooltip="Comments"
          pressed={panelOpen}
          aria-label="Comments"
          className="relative"
          onClick={() => setPanelOpen((open) => !open)}
        >
          <ChatsCircle weight="bold" />
          {openCount + asked.length > 0 && (
            <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 font-mono text-[0.625rem] leading-none font-semibold text-brand-foreground tabular-nums ring-2 ring-popover">
              {openCount + asked.length}
            </span>
          )}
        </ToolbarButton>
      </Toolbar>

      {tool === "draw" && (
        <InkToolbar
          mode={inkMode}
          color={inkColor}
          canUndo={undoStack.length > 0}
          count={drawings.length}
          onModeChange={setInkMode}
          onColorChange={setInkColor}
          onUndo={undo}
          onClear={clearDrawings}
        />
      )}

      {panelOpen && (
        <CommentsPanel
          comments={state.comments}
          requests={asked}
          onPickRequest={pickRequest}
          onCancelRequest={(request) => run(() => sendOp(apiBase, name, { op: "request.cancel", id: request.id }))}
          frameOrder={layout.frames.map((frame) => frame.id)}
          numberOf={numberOf}
          frameTitle={(id) => frameById.get(id)?.title ?? id}
          showResolved={showResolved}
          onShowResolvedChange={setShowResolved}
          onClose={() => setPanelOpen(false)}
          onResolve={(comment, resolved) => run(() => sendOp(apiBase, name, { op: "comment.resolve", id: comment.id, resolved }))}
          onPick={(comment) => {
            if (!reveal(comment.frameId)) {
              setTimeout(() => setActiveComment(comment.id), 480)
              return
            }
            const frame = frameById.get(comment.frameId)
            if (frame && !showsPage(comment.frameId, comment.url)) goTo(frame.id, comment.url ?? null)
            const rect = viewportRef.current?.getBoundingClientRect()
            setSelected(comment.frameId)
            setDraft(null)
            if (comment.resolved) setShowResolved(true)
            if (frame && rect) {
              const zoom = Math.max(cameraRef.current.z, 0.5)
              const wx = frame.left + comment.x
              const wy = frame.top + comment.y
              const usable = rect.width - 344
              flyTo({ z: zoom, x: usable / 2 - wx * zoom, y: rect.height / 2 - wy * zoom })
            }
            setTimeout(() => setActiveComment(comment.id), 480)
          }}
        />
      )}
    </div>
  )
}
