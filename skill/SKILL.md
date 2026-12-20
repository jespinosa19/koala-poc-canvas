---
name: koala-poc-canvas
description: "Explore design options for this project's screens or components on Koala POC Canvas (a local canvas, the `koala-poc-canvas` command) and take the decision with the owner: live variants side by side in rounds (layout, then visual), built by a small team of agents (research, parallel builders, a reviewer) so only checked variants reach the canvas; the owner's verdicts (Pick, Maybe, Out), their requests for more variations or a mix, pinned comments, freehand drawings, and a recorded decision that freezes the losing options. Use when asked to \"put this on the canvas\", \"show me options/variants side by side\", \"lay out three versions/directions of X\", \"what did I comment / draw / ask for\", \"explore the layout of X\", or to check variants visually. Works with any web project that has a dev server."
---

# Koala POC Canvas (any project)

A local infinite canvas where frames are **live iframes of this project's own dev-server routes**. The owner pans, zooms, focuses a frame, pins comments (a point or a dragged area) and draws on it (pen, marker, arrows, boxes, circles); you read all of it with the CLI. Everything stays on this machine: state lives in `.koala-canvas/` at the project root (add it to `.gitignore`). Nothing goes to any cloud.

All commands print JSON. Run them from the project root. If `koala-poc-canvas` is not installed, say so and stop: install it with `npm i -g https://github.com/jespinosa19/koala-poc-canvas/releases/latest/download/koala-poc-canvas.tgz`, then `koala-poc-canvas skill`.

> In Git Bash on Windows, prefix commands with `MSYS_NO_PATHCONV=1` or `/routes` get rewritten into Windows paths.

## 1. Start the canvas server (once per session)

The canvas runs its own small server and proxies every route to the project's dev server, so frames are same-origin (the canvas can read which element a comment or drawing points at) and hot reload keeps working.

```bash
koala-poc-canvas serve --target http://localhost:5173
```

Run it in the background. Use the dev server's real port (Vite 5173, Next 3000, etc.); start the dev server first if it is not running. It prints the canvas URL, `http://localhost:4848/__canvas/`. `--port` changes 4848. If a server for this folder already answers on that port, reuse it.

## 2. The team: who does what

A round is too much for one context to do well: reading the history, building three or four routes and judging them honestly. Split it. `koala-poc-canvas skill` installs three agent definitions next to this skill (`~/.claude/agents/`); use them with the Agent tool.

| Role | Agent | Does | Never |
| --- | --- | --- | --- |
| **Lead** | you | Talks with the owner, owns the canvas (`init`, `add`, `requests done`, `decide`), dispatches the others, hands over. | Builds variants itself when there are 3 or more. |
| **Research** | `koala-poc-canvas-researcher` (1) | Reads the screen, the design system and the canvas history (verdicts, decisions, comments, drawings, requests) and writes the brief: Keep, Avoid, owner signals, 3–4 directions, one file each. | Edits code or the canvas. |
| **Builders** | `koala-poc-canvas-builder` (1 per direction, **in parallel**) | Each builds its one direction as a scratch route in its own file and self-checks it with `koala-poc-canvas check`. | Touches another builder's file, shared code, or the canvas. |
| **Review** | `koala-poc-canvas-reviewer` (1) | Renders every variant with `koala-poc-canvas check`, judges it against the brief and the owner's signals, and checks the set is genuinely different. PASS or FIX per variant. | Fixes code. |

The owner should never stare at an empty canvas. Nothing in a round waits for the whole set: the canvas opens first and each variant lands the moment it passes.

The flow of a round:

0. **Open the canvas first**, before any agent starts, in the first minute: `init` (first round only), then add the screen as it is today as a reference frame in the round's row (`--title "Today" --note "Reference"`; skip it when the screen does not exist yet, or from round 2, where the previous winner already sits above), and hand over the URL from `koala-poc-canvas open` with one line on what is coming ("4 directions landing here as they pass review"). From round 2 the canvas is already open: just tell the owner which row is filling.
1. **Research** → one researcher with the screen, the round's question and the owner's words. It writes the brief to `.koala-canvas/briefs/<canvas>-r<round>.md` and returns that path plus the direction list. Read the file; if the directions are not really different, send it back once.
2. **Build** → one builder per direction, all launched in the same message so they run in parallel. Give each only the brief's path, its letter, its file and the project root and canvas origin. Never paste the brief into the prompt: the builder reads the file.
3. **Review, one variant at a time** → do not wait for the set. As each builder reports, send that report to the reviewer (the first one spawns it with the brief's path; the next ones go by SendMessage to the same reviewer, so it reads the brief once). It returns PASS or FIX for that variant alone.
4. **Canvas, as each passes** → a PASS goes on the canvas right away with `koala-poc-canvas add` (by you, the lead), the reviewer's one-line verdict in `--note`. The first direction should land minutes after the builders start, not after the slowest one.
5. **Fix loop** → each FIX goes back to *that* builder (SendMessage to the same agent, so it keeps its context) with the reviewer's exact words, then to the reviewer again; the others keep landing meanwhile. At most two loops: if a variant still fails, drop it and tell the owner why.
6. **Set check** → once every variant has landed or been dropped, ask the reviewer for the set verdict (are they really different ideas?). If two collapse into one, rework the weaker one and `update` its frame; never hold the others back for it.
7. **Snapshots** → once the round is up, `koala-poc-canvas freeze --live --row <row>`. The frames stay live, but the canvas only keeps a page loaded near the view and shows the picture when a frame is far or small (the overview), so a canvas with many rounds stays fast. Run it again after an `update` changes a frame's look.

**Layout rounds** may skip the reviewer: the builder's own `check` (status 200, no errors) plus your one look at its screenshot is enough to `add`, because the owner is judging structure and a rough edge does not change the comparison. Keep the reviewer for visual rounds, `mix` and anything the owner will choose from to ship.

Small jobs skip the team: a single `more` variation, a one-line fix after a comment, a round of two variants, or a visual round of up to three variants on a layout already picked can be done directly, still checked with `koala-poc-canvas check` before `add`. Answering a `more` or `mix` request with 2–3 variations is done directly too when the hint is about visuals; use builders and the reviewer when it changes structure. Every agent pays its own start-up context, so spawn them only when the work is really parallel.

Always launch the agents with a fresh context, never as a fork: a fork inherits the lead's whole conversation.

## 3. Building and placing frames

1. **Each variant is its own route**, or one route with a query param (`/playground/login?v=a|b|c`), in a scratch area of the project (a `playground`, `lab` or `dev` route) that does not ship. For apps that need a host to run (a FiveM NUI, an Electron renderer), render the screen with mock data in that route so it works in a plain browser.
2. **Directions, not versions.** 3 or 4 different ideas, one per frame, titled with a letter and the idea: "A · Dense table", "B · Cards by status".
3. **Check before the canvas:** `koala-poc-canvas check --route "/playground/login?v=a" [--device mobile] [--full] [--theme dark]` renders the route without adding it and returns `status`, `errors` (console errors and uncaught exceptions) and a screenshot `file` to open.
4. **Create the canvas at the start of the round, not the end:** `koala-poc-canvas init login --title "Login, three directions"` (it becomes current; `--canvas <name>` targets another one), then `open` and hand the URL over while the team works.
5. **Add each frame as soon as its variant passes**, grouped in rows (by round, breakpoint or question):
   ```bash
   koala-poc-canvas add --route "/playground/login?v=a" --title "A · Single column" --row "Round 1 · Layout" --device desktop --note "Review: pass"
   koala-poc-canvas add --route "/playground/login?v=a" --title "A · Single column" --row Mobile --id login-a-mobile --device mobile
   ```
   Devices: `desktop` 1440×900, `laptop` 1280×800, `tablet` 820×1180, `mobile` 390×844, or `--width --height`. `check.reachable: false` or a non-200 `status` means the route is broken: fix it before handing over. Frames can also be `--url http://…` (another server, not proxied) or `--image shot.png`.
6. **Hand over** when the row is complete: one line per frame and anything dropped. The URL went out at the start.

## 4. Feedback: comments, drawings, requests

Read all three whenever the owner says they left feedback ("mira lo que he comentado", "I drew on it"):

- `koala-poc-canvas comments` lists open comments: `frameId`, `kind` (`point` or `area`), `x`/`y` (and `area.width/height`) in frame pixels, the frame's scroll at that moment, and `target` (the element under the pin or the area's centre: a `selector` with ids/`data-slot`s and its text). Change that element first; for an area, everything inside it.
- `koala-poc-canvas drawings` lists what the owner drew: `tool` (pen, marker, arrow, rect, ellipse), `color`, `frameId` (or null for the open canvas), `bounds` in frame pixels, `target` (for an arrow, the element under its **head**; otherwise under the drawing's centre), `nearComments` (comments pinned on or next to it: read them together) and a plain-language `describe`. Coordinates alone are hard to read: **always look** with `koala-poc-canvas screenshot <frame> --pins`, which draws the comments and the drawings on the frame. Typical meanings: an arrow says "this, here" or "move this there"; a box or circle marks a region; a marker highlights; a strike-through pen line usually means "remove".
- The owner can click through a selected frame, so a frame may show another page than its variant. A comment or drawing made there carries `url` (the page it was made on; the CLI adds a `page` note or says so in `describe`), and a verdict given there carries `verdictUrl` on the frame. Feedback with a `url` is about that page, not the variant: read it as context, and `screenshot --pins` leaves it out because the shot is the variant.
- `koala-poc-canvas context` says which frame the owner has selected or focused now, with its open comments and drawings. "This one" means `focused ?? selected`.
- After changing the code (frames hot-reload on their own): `koala-poc-canvas comments resolve <id> --note "what changed"`, or `koala-poc-canvas comments reply <id> "question"` without resolving. Drawings have no thread: once acted on, take them off with `koala-poc-canvas drawings remove <id...>` and say in chat what you changed for each.

Other commands: `update <frame> [--title --route --url --width --height --device --row --note]`, `remove <frame>`, `list`, `list --all`, `use <canvas>`, `drawings clear [--frame F]`.

## 5. Explore and decide

The canvas is where the owner weighs options before committing to one, the way they used to in Figma: layout options, visual options, then a decision on record.

1. **Rounds are rows.** One row per question, named for it: `Round 1 · Layout`, then `Round 2 · Visual` built on the chosen layout. Settle structure before styling: a layout round keeps the visual plain so the comparison is about the layout.
2. **The owner marks frames** Pick, Maybe or Out (`verdict` in `list`/`context`). Out frames read dimmed and struck through. They are signal for the next round's research.
3. **The owner asks from the canvas.** Run `koala-poc-canvas requests` whenever you read comments. Three kinds:
   - `more`: variations of one frame, with an optional hint. Build 2 or 3 that push the hint in different directions (builders in parallel, then review) and add each with `--from <frame>`: it lands right after the original, same row and size. Title them as children ("A2 · Bolder price").
   - `mix`: two frames or more, and what to take from each. Build one frame that does exactly that, reviewed, added `--from` the first frame.
   - `decide`: the owner chose this frame (its verdict is already Pick), the text is the reason. Run `decide` (below) with that reason, in the owner's words.
   Close each one with `koala-poc-canvas requests done <id> --frames <new ids> --note "what you did"`.
4. **Record the decision:** `koala-poc-canvas decide "<row>" --why "the reason, in a sentence"` (or pass a frame id instead of the row name). The winner is the row's single Pick, or `--winner <frame>`. Every other frame in the row is captured in the owner's theme and **frozen** into an image, so the record survives when you delete the losing routes; `--keep` leaves them live. `koala-poc-canvas decisions` lists them all; `koala-poc-canvas thaw <frame>` brings a frozen frame back to its route.
5. **After a decision:** start the next round's research on the winner, or fold it into the real code when the owner says so. Frozen frames stay as the history of the exploration.

## 6. View modes: canvas, slider, one by one

The owner chooses how to look at the frames (the switch at the top right, or **S** and **O**); the mode lives in the canvas state, so it survives a reload and you can set it:

- `koala-poc-canvas view canvas`: every frame in its row (the default).
- `koala-poc-canvas view slider --pair A,B` (or `--pair A B`, or `--row "Round 1 · Layout"` for that row's first two frames): A and B overlaid at the same size, A on the left, with a divider the owner drags. Both pages stay live and scroll together when both are served through the canvas (a `--url` frame on another origin scrolls on its own). Frames of different sizes start at the same top-left corner. Use it for **before/after** and for two close variants where the difference is a few pixels: put the "before" frame first.
- `koala-poc-canvas view one [--frame F | --row R]`: one frame fills the view, live, and ←/→ step through every frame row by row.
- `koala-poc-canvas view` prints the current mode, pair and frame; `context` includes it as `view`.

**Comparisons (before/after, ours vs a reference, A vs B):** one row per question, named for it, holding exactly the two frames, "before" or the reference first, **at the same size** (same `--device` or `--width --height`) so the slider overlays them pixel for pixel. Then open the canvas straight in the slider: `view slider --row "<question>"` (or `--pair <before>,<after>`), and hand over the URL. The owner steps through the questions with ↑/↓ and marks verdicts on each side. Prefer frames served through the canvas (`--route`) for both sides: a `--url` frame on another origin works but does not scroll in step. Comments and drawings made in the slider belong to the side under the pointer, in one by one to the frame shown, and read the same as any other (`frameId`).

## 7. Keep frames alive

A frame is a window onto a server, not a copy. **It lives only as long as its server**: when the dev server behind a route or a `--url` stops, the frame goes dark, even a winner. The page then says "This frame's server isn't answering" with the URL and a Reload button (or shows the frame's snapshot, labelled), and a frame whose server comes back reloads on its own.

- **Serving frames from a worktree or a second dev server:** start that server so it outlives your turn (in a Terminal tab, or a background process that is not tied to the turn), and never with a command that sweeps or kills other servers. Note its port in your hand-over.
- **Before handing over:** run `koala-poc-canvas check --route …` (or `--url …`) on every frame you added, right before you give the owner the URL. A frame that doesn't answer is not handed over.
- **Before stopping a server a canvas points at:** `koala-poc-canvas freeze <frame…>` (or `--row R`) every frame it serves, winners included. It captures them in the owner's theme and keeps them as images, so the canvas survives; `thaw <frame>` brings one back to its route. `freeze --live <frame…>` keeps the frame live and stores the picture as its snapshot, shown only while the server is down. `decide` already freezes the losers and stores a snapshot of the winner. Freeze needs the server up: freeze first, stop the server after.
- **If the owner says the canvas is black (or empty):** run `check` on each frame (`list` gives `liveUrl`). Bring back the server that stopped, in a way that outlives the turn; if it can't come back, freeze what can still be captured and tell the owner which frames are only placeholders now.

## Rules

- Frames reference routes, never copies. To change a variant, edit its route.
- Only checked variants go on the canvas (reviewed, except in a layout round); the owner's time is the scarce resource, and so is their waiting: a variant that passes goes up at once, never held for the rest of the set.
- Builders never share a file. Two agents editing one file in parallel is how variants silently overwrite each other.
- Never edit `.koala-canvas/*.json` by hand: the CLI writes atomically and the page updates live.

## On the canvas, for the owner

Wheel/trackpad pans; Ctrl or ⌘ + wheel, or pinch, zooms smoothly; drag the background (or Space + drag) pans. Click selects, double-click or F focuses a frame (it becomes interactive; Esc goes back; ←/→ step). ⇧1 fits all. **V** moves, **C** comments (click a point or drag an area), **D** draws: 1 pen, 2 marker, 3 arrow, 4 box, 5 circle, E eraser (drag across marks), a colour row, Ctrl Z undo, and a clear button. These keys work even while a focused frame's page has the keyboard. P, M and X mark the selection Pick, Maybe or Out. Shift-click adds frames to the selection. The frame toolbar has More like this, Choose this and Compare with… (the slider with another frame); with two frames or more selected, Mix (and with exactly two, Compare). **S** toggles the slider: drag the divider or use ←/→ (Shift: bigger steps), **B** flips to all of one side, ↑/↓ go to the previous or next row's pair. **O** toggles one by one: ←/→ step, the strip at the bottom jumps. Esc goes back to the canvas.
