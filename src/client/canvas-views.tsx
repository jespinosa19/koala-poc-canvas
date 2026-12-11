"use client"

import * as React from "react"
import { ArrowsLeftRight, Slideshow, SquareSplitHorizontal, SquaresFour } from "koala-icons"

import { cn } from "@/lib/utils"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type { CanvasViewMode } from "../store"
import type { PlacedFrame } from "./camera"
import { Toolbar, ToolbarButton, ToolbarToggleGroup, ToolbarToggleItem } from "./canvas-toolbar"

/*
 * The canvas's view modes: Canvas (rows), Slider (two frames overlaid with a divider: before/after)
 * and One by one (a frame fills the view). The modes move and clip the same iframes the canvas
 * already shows, so a page never reloads on a switch and comments and drawings keep working.
 */

export const VIEW_LABEL: Record<CanvasViewMode, string> = { canvas: "Canvas", slider: "Slider", single: "One by one" }
export const VIEW_KEY: Record<CanvasViewMode, string> = { canvas: "Esc", slider: "S", single: "O" }
const VIEW_ICON: Record<CanvasViewMode, typeof SquaresFour> = {
  canvas: SquaresFour,
  slider: SquareSplitHorizontal,
  single: Slideshow,
}

export function ViewSwitch({
  mode,
  onChange,
  className,
}: {
  mode: CanvasViewMode
  onChange: (mode: CanvasViewMode) => void
  className?: string
}) {
  return (
    <Toolbar aria-label="View" className={className}>
      <ToolbarToggleGroup
        type="single"
        value={mode}
        onValueChange={(value) => value && onChange(value as CanvasViewMode)}
        aria-label="View"
      >
        {(["canvas", "slider", "single"] as const).map((item) => {
          const Icon = VIEW_ICON[item]
          return (
            <ToolbarToggleItem
              key={item}
              value={item}
              tooltip={VIEW_LABEL[item]}
              shortcut={VIEW_KEY[item]}
              aria-label={VIEW_LABEL[item]}
            >
              <Icon weight="bold" />
            </ToolbarToggleItem>
          )
        })}
      </ToolbarToggleGroup>
    </Toolbar>
  )
}

type Rows = { row: string; frames: PlacedFrame[] }[]

export function rowsOfPlaced(frames: PlacedFrame[]): Rows {
  const rows: Rows = []
  for (const frame of frames) {
    const last = rows.find((item) => item.row === frame.row)
    if (last) last.frames.push(frame)
    else rows.push({ row: frame.row, frames: [frame] })
  }
  return rows
}

/** A menu of every frame, by row: the slider's side pickers and "Compare with…". */
export function FramePicker({
  frames,
  value,
  exclude,
  label,
  onPick,
  children,
}: {
  frames: PlacedFrame[]
  value?: string
  exclude?: string
  label: string
  onPick: (id: string) => void
  children: React.ReactElement
}) {
  const rows = rowsOfPlaced(frames.filter((frame) => frame.id !== exclude))
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent align="center" sideOffset={10} className="max-h-[min(28rem,var(--radix-dropdown-menu-content-available-height))] min-w-64 overflow-y-auto">
        <DropdownMenuLabel>{label}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={value ?? ""} onValueChange={onPick}>
          {rows.map(({ row, frames: items }) => (
            <React.Fragment key={row}>
              {rows.length > 1 && <DropdownMenuLabel className="text-xs text-muted-foreground">{row}</DropdownMenuLabel>}
              {items.map((frame) => (
                <DropdownMenuRadioItem key={frame.id} value={frame.id}>
                  <span className="truncate">{frame.title}</span>
                </DropdownMenuRadioItem>
              ))}
            </React.Fragment>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** A toolbar button that opens a FramePicker. */
export function PickerButton({
  title,
  className,
  ...props
}: Omit<React.ComponentProps<typeof ToolbarButton>, "children"> & { title: string }) {
  return (
    <ToolbarButton className={cn("w-auto max-w-56 gap-1 px-2 text-sm font-medium text-foreground", className)} {...props}>
      <span className="truncate">{title}</span>
    </ToolbarButton>
  )
}

/**
 * The slider's divider, in screen space over the two frames: drag it, or use the keys (←/→ move it,
 * B flips to one side). `left`/`top`/`height` place the line; the knob stays inside the viewport.
 */
export function SliderDivider({
  left,
  top,
  height,
  viewHeight,
  split,
  onDrag,
  onDragChange,
}: {
  left: number
  top: number
  height: number
  viewHeight: number
  split: number
  onDrag: (clientX: number) => void
  onDragChange: (dragging: boolean) => void
}) {
  const visibleTop = Math.max(top, 0)
  const visibleBottom = Math.min(top + height, viewHeight)
  const knob = (visibleTop + visibleBottom) / 2 - top
  const start = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const el = event.currentTarget
    try {
      el.setPointerCapture(event.pointerId)
    } catch {}
    onDragChange(true)
    onDrag(event.clientX)
    const move = (next: PointerEvent) => {
      if (!next.buttons) return up()
      onDrag(next.clientX)
    }
    const up = () => {
      el.removeEventListener("pointermove", move)
      el.removeEventListener("pointerup", up)
      el.removeEventListener("pointercancel", up)
      onDragChange(false)
    }
    el.addEventListener("pointermove", move)
    el.addEventListener("pointerup", up)
    el.addEventListener("pointercancel", up)
  }
  return (
    <div
      data-canvas-divider=""
      role="slider"
      aria-label="Divider"
      aria-orientation="horizontal"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(split * 100)}
      onPointerDown={start}
      style={{ left, top, height }}
      className="group/divider pointer-events-auto absolute w-6 -translate-x-1/2 cursor-ew-resize touch-none"
    >
      <span
        aria-hidden
        className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-foreground shadow-[0_0_0_1px_color-mix(in_oklab,var(--background)_70%,transparent)]"
      />
      <span
        aria-hidden
        style={{ top: knob }}
        className="absolute left-1/2 flex size-8 -translate-1/2 items-center justify-center rounded-full bg-foreground text-background shadow-lg ring-2 ring-background transition-[scale] duration-fast ease-out group-hover/divider:scale-110"
      >
        <ArrowsLeftRight weight="bold" className="size-4" />
      </span>
    </div>
  )
}

/** One by one: every frame as a small chip, by row, to jump to. */
export function FilmStrip({
  frames,
  current,
  onPick,
  className,
}: {
  frames: PlacedFrame[]
  current: string | null
  onPick: (id: string) => void
  className?: string
}) {
  const rows = rowsOfPlaced(frames)
  const listRef = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>("[data-current]")
    active?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" })
  }, [current])
  const index = frames.findIndex((frame) => frame.id === current)
  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label="Frames"
      className={cn(
        "flex max-w-[calc(100%-1.5rem)] items-stretch gap-3 overflow-x-auto rounded-md bg-popover p-1.5 text-popover-foreground shadow-lg ring-1 ring-border ring-inset [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        className,
      )}
    >
      {rows.map(({ row, frames: items }, rowIndex) => (
        <div key={row} className="flex shrink-0 items-stretch gap-1">
          {rows.length > 1 && (
            <span
              title={row}
              className="flex items-center px-1 font-mono text-[0.625rem] font-medium text-muted-foreground tabular-nums"
            >
              {String(rowIndex + 1).padStart(2, "0")}
            </span>
          )}
          {items.map((frame) => {
            const on = frame.id === current
            const ratio = frame.width / frame.height
            return (
              <button
                key={frame.id}
                type="button"
                role="tab"
                aria-selected={on}
                data-current={on || undefined}
                title={`${row} · ${frame.title}`}
                onClick={() => onPick(frame.id)}
                className={cn(
                  "flex h-10 max-w-56 cursor-pointer items-center gap-2 rounded-sm px-2 text-left text-xs font-medium outline-none",
                  "transition-[background-color,color] duration-fast ease-out focus-visible:ring-2 focus-visible:ring-brand",
                  on ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground",
                  frame.verdict === "out" && !on && "opacity-60",
                )}
              >
                <span
                  aria-hidden
                  style={{ aspectRatio: String(Math.min(2.4, Math.max(0.45, ratio))) }}
                  className={cn(
                    "h-5 shrink-0 rounded-[2px] ring-1 ring-inset",
                    on ? "bg-brand/25 ring-brand" : "bg-foreground/[0.06] ring-foreground/20",
                    frame.verdict === "pick" && !on && "bg-brand/40 ring-brand/60",
                  )}
                />
                <span className={cn("truncate", frame.verdict === "out" && "line-through decoration-muted-foreground/50")}>
                  {frame.title}
                </span>
              </button>
            )
          })}
        </div>
      ))}
      <span className="sr-only" aria-live="polite">
        {index >= 0 ? `${index + 1} of ${frames.length}` : ""}
      </span>
    </div>
  )
}
