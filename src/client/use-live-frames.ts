"use client"

import * as React from "react"

import type { Camera, PlacedFrame } from "./camera"

/** A frame goes live within half a view of the screen, and parks once it is a view and a half away. */
const MOUNT_MARGIN = 0.5
const PARK_MARGIN = 1.5
/** Under this width on screen, a frame with a snapshot shows the picture instead of its page. */
const SMALL = 160
const SMALL_BACK = 200
/** Pages that load at once: a dev server compiling ten routes together answers none of them fast. */
const SLOTS = 3
const LOAD_TIMEOUT = 10_000

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((id) => b.has(id))

/**
 * Which route frames hold a live page. Only the ones near the view do, a few loading at a time,
 * nearest the centre first; the rest show their snapshot (or the bare ground) until the camera
 * reaches them. Pinned frames (focused, selected, live, navigated) are always live. While the
 * camera moves nothing new mounts, and with `hold` (the slider, One by one) nothing parks.
 */
export function useLiveFrames({
  frames,
  camera,
  view,
  pinned,
  hold,
  moving,
}: {
  frames: PlacedFrame[]
  camera: Camera
  view: { width: number; height: number }
  pinned: readonly string[]
  hold: boolean
  moving: boolean
}) {
  const [live, setLive] = React.useState<ReadonlySet<string>>(() => new Set())
  const liveRef = React.useRef(live)
  const loading = React.useRef(new Map<string, number>())
  const [settled, setSettled] = React.useState(0)
  const pinnedKey = pinned.join(" ")

  const loaded = React.useCallback((id: string) => {
    const timer = loading.current.get(id)
    if (timer === undefined) return
    window.clearTimeout(timer)
    loading.current.delete(id)
    setSettled((n) => n + 1)
  }, [])

  React.useEffect(() => {
    if (!view.width || !view.height) return
    const pins = new Set(pinnedKey ? pinnedKey.split(" ") : [])
    const prev = liveRef.current
    const next = new Set<string>()
    const queue: { id: string; distance: number }[] = []
    for (const frame of frames) {
      if (frame.kind === "image") continue
      const was = prev.has(frame.id)
      if (pins.has(frame.id) || (hold && was)) {
        next.add(frame.id)
        continue
      }
      if (hold) continue
      const left = camera.x + frame.left * camera.z
      const top = camera.y + frame.top * camera.z
      const width = frame.width * camera.z
      const height = frame.height * camera.z
      const margin = was ? PARK_MARGIN : MOUNT_MARGIN
      const near =
        left < view.width * (1 + margin) &&
        left + width > -view.width * margin &&
        top < view.height * (1 + margin) &&
        top + height > -view.height * margin
      const small = Boolean(frame.snapshot) && width < (was ? SMALL : SMALL_BACK)
      if (!near || small) continue
      if (was) next.add(frame.id)
      else if (!moving)
        queue.push({ id: frame.id, distance: Math.hypot(left + width / 2 - view.width / 2, top + height / 2 - view.height / 2) })
    }
    for (const [id, timer] of loading.current) {
      if (next.has(id)) continue
      window.clearTimeout(timer)
      loading.current.delete(id)
    }
    queue.sort((a, b) => a.distance - b.distance)
    for (const { id } of queue) {
      if (loading.current.size >= SLOTS) break
      next.add(id)
      loading.current.set(
        id,
        window.setTimeout(() => loaded(id), LOAD_TIMEOUT),
      )
    }
    if (sameSet(prev, next)) return
    liveRef.current = next
    setLive(next)
  }, [camera, frames, hold, loaded, moving, pinnedKey, settled, view])

  React.useEffect(
    () => () => {
      for (const timer of loading.current.values()) window.clearTimeout(timer)
    },
    [],
  )

  return { live, loaded }
}
