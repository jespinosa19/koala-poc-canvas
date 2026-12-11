import { now, readCanvas, nextContext, nextView, updateCanvas } from "./store"
import { mutateCanvas, type CanvasOp } from "./ops-core"

export type { CanvasOp }

export function applyCanvasOp(name: string, body: CanvasOp, cwd?: string) {
  const stamp = now()
  let created: string | null = null
  if (body.op === "context") {
    const current = readCanvas(name, cwd)
    if (current && !nextContext(current.context, body)) return { rev: current.rev, id: null, unchanged: true }
  }
  if (body.op === "view") {
    const current = readCanvas(name, cwd)
    if (current) {
      const { updatedAt: _a, ...next } = nextView(current, body, stamp)
      const { updatedAt: _b, ...before } = current.view ?? { mode: "canvas", updatedAt: "" }
      if (JSON.stringify(next) === JSON.stringify(before)) return { rev: current.rev, id: null, unchanged: true }
    }
  }
  const state = updateCanvas(
    name,
    (draft) => {
      created = mutateCanvas(draft, body, stamp)
    },
    cwd,
  )
  return { rev: state.rev, id: created }
}
