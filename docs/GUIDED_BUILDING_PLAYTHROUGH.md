# Guided Ride Building — Agent-Simulated Novice Playthrough

> **Disclosure:** This is an **agent-simulated novice walkthrough** performed by an
> AI worker driving a headless Chromium browser. It is **NOT evidence from a real
> child or human player**. All findings below are observations from scripted,
> label-driven interaction with the built app, intended to seed real usability
> testing with actual novices.

## 1. Test Configuration

| Item | Value |
| --- | --- |
| Date | 2026-12-30 (PST, local checkout, milestone "Guided Ride Building" follow-ups applied) |
| Build | `npm run build` (Vite production build, served by `vite preview` on 127.0.0.1:4174) |
| Browser | Headless Chromium (Playwright, SwiftShader ANGLE WebGL) |
| Novice pass viewports | Desktop 1280×800 (mouse); Phone 420×900 (`hasTouch`, touch-only input) |
| Entry flow | Default: load `/` with **no query parameters** (no `?e2e` seam), dismiss the tour via the visible "Skip tour" button |
| State | Fresh browser context per pass (no storage, no save injection) |
| Rules for the novice pass | Only player-visible labels, instructions and live-region text were used. No dev shortcuts, no debug harness, no source/docs knowledge, no tile coordinates during the novice pass. |
| Harness scripts | `/tmp/cf-novice-playthrough.mjs`, probes `/tmp/cf-probe*.mjs` (kept outside the repo; text transcript below is the artifact) |

## 2. Ordered Player-Visible Actions (Novice Pass)

### Pass A — Desktop 1280×800, mouse

1. **A1–A3** Loaded the default entry; HUD buttons visible (Pause, speed, Research,
   Finances, Scenarios, Save, Load, Staff, Sound, Guide, Inspect, Raise, Lower).
   Clicked **"Skip tour"**. → Worked.
2. **A4–A6** Found the flat-ride tool by its visible label; tapped/selected
   **Ferris wheel**. Guidance panel appeared: title *"Ferris wheel — $1,200 —
   facing north"*, instruction *"Pick an empty, dry 2×2 tile — its marked access
   squares need paths connected to the park gate. Rotate with R; cancel with
   Esc."* → Worked; wording is plain-language.
3. **A7–A9** Moved the mouse to the **centre of the diorama** and clicked.
   **Nothing happened**: the live line stayed at *"Point at a tile — or use the
   arrow keys — to preview."* and no persistent note appeared. Moving the pointer
   away kept the note hidden. → **BROKEN for the novice — see Issue 1.** The
   click was being swallowed by the guidance panel, which covers the map centre
   at this viewport (diagnostics in §5).
4. **A10–A11** Used the visible **Cancel** control: note cleared, tool remained
   selected. → Worked.
5. **A12** Re-aimed lower on the map; the live line still reported idle at that
   exact point (that pixel also sits under the panel footprint).
6. **A13–A15** Opened the **Coaster** builder via the dock button, opened the
   **Blueprints** tab (4 blueprint chips), picked *"Meadow Runner $1,530"*, then
   scanned the map using only the in-game **"Ready to place"** hint until a legal
   tile was found and clicked it. Status line: *"Meadow Runner built at 8, 9
   facing north — $1,530 charged."* → Worked; the ready-hint made tile-hunting
   feasible without knowing coordinates.
7. **A16** After the circuit closed, the checklist panel appeared:
   *"Open the coaster"* with steps *▸1. Add entrance ○2. Add exit ○3. Open ride*.
   → Worked.
8. **A17–A19** Clicked **"Add entrance"**: instruction *"Step 1 of 3: click the
   entrance tile — or pick a suggested spot below."* No suggestion chips existed
   (no paths in the park), so the panel showed the explanatory note *"No
   suggested spots nearby — booths do not need to touch the track. Build a path
   connected to the park gate, then place a booth facing it."* → Worked as
   designed (never silent), but the novice cannot finish the checklist without
   first learning the Path tool — see Observation O-1.
9. The novice pass stopped here (booth placement requires a connected path; the
   note names the next action, and the Path tool is discoverable in the dock).

### Pass B — Phone 420×900, touch only (fresh context)

1. **B1–B3** Same entry flow; at this width the dock collapses behind a **"Tools"**
   toggle. Opened it; **Ferris wheel** visible inside the drawer; selected by tap;
   closed the drawer again. → Worked; all targets ≥44 px.
2. **B4** Guidance panel readable at phone width: *"Ferris wheel — $1,200 —
   facing north"*. → Worked.
3. **B5–B6** Tapped the map centre: a **Build — $1,200** confirm button appeared
   (tap previews before charging) and the line read *"✗16, 17 — No path at the
   marked access square. Add a path on the marked square."* Cash unchanged.
   → Worked; the touch preview-before-charge flow is clear.
4. **B7** Tapped **Build** on the blocked spot: refused visibly, nothing charged,
   tool still selected, reason still on the line. → Worked.
5. **B8** Tapped **Cancel**: staging cleared, tool choice survived. → Worked.

## 3. Did the Novice Complete the Tasks Unassisted?

- **Flat-ride guidance panel (name/cost/facing/instruction):** YES — discoverable,
  plain language, correct on both viewports.
- **Recover from a bad flat-ride placement:** PARTIALLY. On touch (Pass B) the
  full loop worked (tap → ✗ reason → Build refused → Cancel). On desktop
  (Pass A) the novice's first clicks landed on the guidance panel instead of the
  map and produced **no feedback at all** (Issue 1); once aiming away from the
  panel, blocked spots explain the reason and Cancel works.
- **Open a coaster (checklist flow):** PARTIALLY. Track placement via the
  "Ready to place" hint worked; the checklist appeared; "Add entrance" gave the
  path-rule note. Full booth placement was not completed in the novice pass
  because the default park has no paths and the novice did not (yet) switch to
  the Path tool — the panel note does name that next action (O-1).

## 4. Prioritized Issues

### Issue 1 (HIGH) — Guidance panel covers the map centre and swallows map clicks

- **Repro:** Desktop 1280×800, fresh load, Skip tour, select Ferris wheel. The
  frosted guidance panel renders at approximately x 320–960, y 317–508 — the
  centre of the diorama. Click/hover there: nothing happens (no candidate line,
  no miss feedback, no placement).
- **Root cause (measured, §5):** `--hud-dock-h` computes to **280 px** at this
  viewport (multi-row dock), and `.hud--build-guidance` is anchored at
  `bottom: calc(var(--hud-dock-h, 96px) + 12px)` → the panel is pushed up into
  the map's middle third. The panel is `pointer-events: auto` (required for its
  buttons), so map input in that 640×~190 px region is silently eaten.
- **Expected:** Map clicks/hovers in the middle of the diorama reach the canvas;
  HUD panels sit above/below the play area, not over it.
- **Actual:** The panel blocks the most natural aim point (screen centre); the
  novice gets zero feedback there and may conclude the game is broken. The
  persistent rejected-click notes (flat and booth) are therefore easy to never
  see on desktop.
- **Suggested fix (not implemented — out of Lane-3 follow-up scope):** cap the
  panel's bottom offset (e.g. `bottom: min(calc(var(--hud-dock-h) + 12px), 34vh)`
  with internal scrolling), or relocate the panel to the top-centre under the
  stats bar when `--hud-dock-h` exceeds ~30 vh, or narrow the panel and dock it
  to a screen corner. Also consider a one-line "click the map to aim" hint when
  a build flow is active and the pointer is over the panel.

### Issue 2 (MEDIUM) — Clicks on the panel background during a build flow are silent

- **Repro:** Same as Issue 1; click the panel's non-button area.
- **Expected vs actual:** During an active build flow, a click that does not hit
  the map gives no acknowledgment. Even after Issue 1 is fixed, tapping the
  panel chrome could feel dead. **Suggested fix:** ignore pointerdown on the
  panel body for map purposes *and* surface a hint, or (simplest) fix Issue 1 so
  the panel rarely overlaps aim points.

### Issue 3 (LOW) — Touch rejection note duplicates the live line only while staged

- **Observed (B7):** after tapping Build on a blocked spot, the persistent note
  stays hidden because the live candidate line already carries the identical
  reason (duplicate suppression, same rule as flat mouse flow). The reason is
  visible, so this is acceptable; noted so real-user testing can confirm novices
  read the line rather than waiting for a separate note.

### Observation O-1 — Checklist depends on a path the player must discover separately

- After "Add entrance" with no paths built, the only guidance is the note text
  *"Build a path connected to the park gate…"*. The Path tool is in the dock but
  is not cross-linked or highlighted from the checklist. A novice may stall.
  **Suggested fix:** make the note's action clickable (e.g. a "Build a path"
  button that selects the Path tool), or highlight the Path dock button while
  the note is shown.

## 5. Controlled Diagnostic Probes (separate from the novice pass)

These probes used DOM measurement and synthetic events **after** the novice pass
to diagnose Issue 1. They are not part of the novice experience:

1. `elementsFromPoint(640, 400)` with the Ferris wheel selected returned
   `SECTION.build-guidance` (rect 320,328 → 960,496) above `CANVAS` — proving the
   panel, not the canvas, receives map-centre clicks.
2. `getComputedStyle(#build-guidance-root)`: `position: absolute`,
   `bottom: 292px`, `--hud-dock-h: 280px`, parent `#app` is `position: fixed` —
   proving the tall dock pushes the panel into the map centre.
3. Synthetic `PointerEvent` dispatch directly on the canvas at (640,400) produced
   the expected blocked-reason announcement ("No path at the marked access
   square…"), proving the map/canvas path works and the panel is the obstacle.
4. Event capture listeners on the canvas recorded **zero** events for a real
   mouse click at (640,400); window-level capture showed the events targeting
   the `SECTION.build-guidance` element.

## Follow-up retest

The map-center hit target and **Build a path / Back to coaster setup** handoff were implemented and regression-tested. The [second novice walkthrough](GUIDED_PARK_WALKTHROUGH.md) confirmed the center and Path handoff, but found that the panel can still visually hide the gate approach and that the detour's guidance row does not report path preview or connection progress. It did not reach an operating park.

## 6. What Worked Well (for the record)

- Plain-language instruction + one-next-action wording throughout.
- Preview-before-charge on touch (Build button) — novices cannot accidentally
  spend money.
- Visible Rotate/Cancel controls (never shortcut-only) on both viewports.
- The "Ready to place" builder hint makes blueprint placement feasible without
  any coordinate knowledge.
- Checklist marks (✓/▸/○ + aria-current) communicate progress state clearly.