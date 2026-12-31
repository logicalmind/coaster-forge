# Guided Operating Park — Agent-Simulated Novice Playthrough (Run 2)

> **Disclosure:** This is an **agent-simulated novice walkthrough** performed by
> an AI worker driving a headless Chromium browser via Playwright. It is **NOT
> evidence from a real child or human player**. All findings are observations
> from scripted, label-driven interaction with the production build, intended
> to seed real usability testing with actual novices.

> **Result: Partial.** The track was built and the Path handoff worked. The worker
> timed out after trying to get a usable view of the gate and before placing a
> connected path. This records what the browser run actually reached, not proof
> that a novice cannot finish.

## 1. Test Configuration

| Item | Value |
| --- | --- |
| Date | 2026-12-30 (PST, local checkout, post "map-centre + Build a path" follow-ups; full suite 18 browser tests green) |
| Build | Fresh `npm run build` (Vite production build of current `src/`), served by `vite preview` on 127.0.0.1 (preview server stopped after the worker timed out) |
| Browser | Headless Chromium (Playwright 1.66.1, `--use-angle=swiftshader` WebGL), **fresh desktop context 1280×800, mouse** |
| Entry flow | Default `/` with **no query parameters**; onboarding dismissed via the visible "Skip tour" button |
| State | Fresh browser context (no storage, no save injection, no `?e2e` seam, no synthetic state) |
| Novice rules | Navigation used visible screen positions, UI labels, guidance, and app announcements. No prior map coordinates or debug state. App status and hit-testing were also captured as diagnostic evidence; some announcements are intended for assistive technology and may not be visible. |
| Goals | (1) connected path from the gate, (2) flat ride placed, (3) coaster open, (4) guests using rides / ticket income observed, (5) food/drink stall if discoverable + budget allows, (6) guided scenario win (bonus) |
| Harness scripts | `/tmp/cf-park-run/run.mjs` + evidence log `/tmp/cf-park-run/log.*` and screenshots `/tmp/cf-park-run/shots/` (all outside the repo) |

## 2. Ordered Browser Walkthrough

1. Started with **$10,000** in Meadows Sandbox and selected **Skip tour**. A hit test confirmed the center pixel (640, 400) reached the canvas. The separate Playwright regression confirms this also works with the flat-ride guidance panel active.
2. Opened **Coaster → Blueprints → Meadow Runner**, tried positions on the map, and placed the track for **$1,530**. The guide showed the coaster-opening checklist.
3. Selected **Add entrance → Build a path**. The dock showed **Path** selected and the guidance panel displayed **Back to coaster setup**, as expected. The live candidate row continued to say “Point at a tile — or use the arrow keys — to preview.” Hovering over the map and pressing ArrowRight did not change that row during this detour.
4. Tried to locate an exposed starting spot next to the north gate. The upper guidance panel appeared over the gate or the strip directly below it in the screenshots. Right-dragging changed the view, but the worker timed out while looking for the first path tile. No successful path placement or return to the coaster checklist was observed in this walkthrough. A separate automated test verified path placement and the Back action.

## 3. Goal Scorecard

| Goal | Observed result |
| --- | --- |
| Build coaster track | **Done** — Meadow Runner placed, $8,470 remaining |
| Build a connected path from the park gate | **Not completed** — Path tool activated, no placement observed |
| Place a flat ride | **Not reached** |
| Open the coaster | **Not reached** |
| Observe ride use or ticket income | **Not reached** — guest count alone is not evidence of ride use |
| Add a stall | **Not reached** |

## 4. Issues & Follow-ups

1. **High — The guidance panel can hide the gate approach at 1280×800.** The center is clickable now, but the upper panel visually covers the north gate or adjacent tiles during the path detour. Repro: place Meadow Runner, select **Add entrance → Build a path**, and try to locate where to start. Expected: the gate and at least one first path tile are visible. Prefer a compact side panel during the detour and highlight the gate plus the first legal connected tile. Check the gate itself, not only the screen center, in the next regression.
2. **Medium — Path detour promises a preview it does not provide in the guidance row.** The prompt still suggests the arrow keys, but neither hovering nor pressing ArrowRight updates that row. Show path-specific preview/placement feedback and connection progress, or remove the shortcut claim until the Path tool supports it. The 3D path ghost is separate from this issue.
3. **Retest the full loop after these fixes.** Start with fresh storage and no debug helpers. Confirm someone can start a connected path, return to set both booths, open the coaster, place a flat ride, and observe ride use or ticket income. Then repeat with a real first-time player.

## Run 3 — The coaster opened and earned ticket income

Fresh 1280×800 browser context against the updated production build, with no test query, save injection, or pre-known tile coordinates. This was an agent-driven browser retry, not a human playtest. Browser evidence was recovered from Worker 3's log after the worker timed out during an optional second attempt.

1. Selected **Coaster → Blueprints → Meadow Runner**, found a spot using the placement feedback, and built it for **$1,530**.
2. Chose **Add entrance → Build a path → Place marked path — $15**. The panel confirmed the connection to the park gate; cash was **$8,455**. No manual search for a first path square or camera pan was needed.
3. Chose **Back to coaster setup**, picked the first available suggestion for each booth, and pressed **Open ride**. At **3×**, the Ride Inspector showed **6 riders finished** and **$80 ticket revenue**; cash rose to **$8,535**. By the end of this pass, the inspector showed **32 riders finished** and **$330 ticket revenue**.
4. The park was operating, but it was **not a complete mixed-ride park**. The Ferris wheel scan found no legal spot with only one built path tile; the later retry also found no valid spot during its completed facing passes. The Burger stall attempt was refused, and no stall purchase or sale was verified.

**Next usability issue:** The coaster starter path is enough to open the coaster, but the first offered booth spot can occupy the tile straight ahead of the path. A flat ride needs two connected access squares. Test offering booth spots that leave a path extension open, and make the flat-ride error offer the same **Build a path** handoff (including both marked access squares). The stall attempt used a stale or unrelated “Ready” reading in the harness, so this run did not establish a stall preview/commit bug.

## Follow-up — Complete mixed park in a controlled browser regression

Booth suggestions now preserve the straight extension from the starter path when other legal spots exist. A rejected flat-ride placement now offers **Build a path**, marks one affordable-to-confirm tile at a time on a route to both access squares, and returns to the original ride position and facing for purchase. Path tiles are never bought without a click.

The passing Playwright case **“guided paths leave room for an open coaster, a flat ride, and a food stall”** built Meadow Runner, placed the starter path and both suggested booths, opened the coaster, used the Ferris wheel's path handoff to connect both access squares and build the ride, placed a Burger stall on the connected path, and observed positive ticket revenue in the Ride Inspector. This was a controlled test that used known tile positions through the test projection helper, not a new novice or child playtest. It confirms the complete park is attainable; discoverability without predetermined positions remains the next playtest question.