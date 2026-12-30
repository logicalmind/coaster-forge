# docs/TASKS_SHIP.md — Ship-Readiness & Commercial Depth (Milestones 9–10)

## Orchestrator Rules
- **3-Worker Ownership Lanes:**
  - `worker1` (`opencode-go/deepseek-v4.1-flash`): Owns `src/core/**`, `tests/**`, and contract locking in `src/core/types.ts`. Verify via `./run-checks.sh --unit-only`.
  - `worker2` (`Splash-JJMac128/QFN`): Owns `src/render/**`. Verify via `npm run typecheck`.
  - `worker3` (`Splash-JJMac64/Qwen4-35B-A3B`): Owns `src/ui/**`, `src/audio/**`, `src/style.css`, `index.html`, and `src/main.ts`. Verify via `./run-checks.sh`.
- **Zero External Assets:** All new 3D models, bridges, blueprints, and UI charts must be 100% procedural (Three.js primitives + inline SVG/Canvas).

---

## Milestone 9: Financial Depth, Marketing & Pre-Built Coaster Blueprints
- **Step 1 (Sequential Contract):**
  - `T9.0` **[worker1]** `src/core/types.ts` — Add `LoanState` (`principal`, `maxLoan`, `monthlyInterestRate`), `MonthlyFinancialReport` (rideIncome, shopIncome, admissionIncome, staffWages, loanInterest, researchCost, netProfit), `MarketingCampaignType = 'free_entry' | 'half_price_food' | 'coaster_promo'`, `ActiveCampaign`, `CoasterBlueprint` (id, name, description, estimatedCost, ratings, relativeNodes), and `parkEntryFee: number` to `ParkState`. Verify: `./run-checks.sh --unit-only`.
- **Step 2 (3-Way Parallel Execution):**
  - `T9.1` **[worker1]** `src/core/economy/EconomyManager.ts`, `src/core/economy/MarketingManager.ts`, `src/core/coaster/BlueprintCatalog.ts`, `src/core/guests/GuestManager.ts`, `tests/economyAndBlueprints.test.ts` — Implement bank loan borrow/repay (`$1,000` steps up to `$50,000`, `2%` monthly interest), park admission fee charging at Park Entrance, monthly financial history ring buffer (`12` months), timed marketing campaigns boosting spawn rates/demand, **4 validated closed-circuit Coaster Blueprints** (*Meadow Runner*, *Twin Dropper*, *Canyon Corkscrew*, *Sky Looper*) with one-click grid placement + terrain/collision checks, and unit tests. Verify: `./run-checks.sh --unit-only`.
  - `T9.2` **[worker2]** `src/render/meshes/CoasterRenderer.ts` — Add translucent ghost blueprint footprint preview (`green` when valid placement, `red` when colliding/out-of-bounds) that rotates cleanly in `90°` increments (`R` key) before placement. Verify: `npm run typecheck`.
  - `T9.3` **[worker3]** `src/ui/FinanceModal.ts`, `src/ui/HudOverlay.ts`, `src/main.ts` — Add **Finances & Marketing** modal (Loan borrow/repay buttons, Park Entry Fee `-$1`/`+$1`, SVG/Canvas monthly cashflow bar chart, and Marketing Campaign launch buttons) plus a **Blueprints** tab inside the Coaster Builder dock (`R` rotates ghost blueprint, click stamps full coaster). Verify: `./run-checks.sh`.
- **Step 3 (External Claude Review):** `R9` — Run `./scripts/review-milestone.sh "Milestone 9"`.

---

## Milestone 10: Elevated Paths, Guest/Track Drill-Downs & Interactive Onboarding
- **Step 1 (Sequential Contract):**
  - `T10.0` **[worker1]** `src/core/types.ts` — Add `elevation: number` support to path nodes (`PathNodeKey = "${x},${y},${z}"`), `TerrainBrushSize = 1 | 2 | 3`, `TrackTelemetrySample` (`distance`, `elevation`, `speedKmh`, `verticalG`), and `GuestSnapshot` for individual guest inspection. Verify: `./run-checks.sh --unit-only`.
- **Step 2 (3-Way Parallel Execution):**
  - `T10.1` **[worker1]** `src/core/grid/WorldMap.ts`, `src/core/guests/Pathfinder.ts`, `src/core/coaster/CoasterPhysics.ts`, `tests/elevatedPathsAndTools.test.ts` — Support multi-tile terrain brush sizes (`1x1`, `2x2`, `3x3`), elevated paths/bridges (`y` up to `8` over water or flat terrain) with ramp connectors (`+/- 1` elevation step) in `Pathfinder`, export `sampleTrackTelemetry(coaster)` for UI graphing, and unit tests. Verify: `./run-checks.sh --unit-only`.
  - `T10.2` **[worker2]** `src/render/meshes/ParkPropsMesh.ts`, `src/render/camera/DioramaCamera.ts` — Render wooden/steel bridge deck railings and support pillars under elevated paths, multi-tile selection highlight cursor for `2x2`/`3x3` terrain brushes, and smooth trackpad/pinch zoom normalization. Verify: `npm run typecheck`.
  - `T10.3` **[worker3]** `src/ui/GuestInspector.ts`, `src/ui/RideInspector.ts`, `src/ui/TutorialGuide.ts`, `src/ui/HudOverlay.ts`, `src/main.ts` — Add **Guest Inspector** card (click any guest to view cash, hunger/thirst/nausea/energy bars, and thought history), embed a live **2D SVG Speed & Elevation Telemetry Graph** in `RideInspector`, add `1x1`/`2x2`/`3x3` brush + Elevate Path (`PageUp`/`PageDown` or HUD +/-) controls + hover tooltips with hotkeys (`1–9`, `Space`, `Esc`), and add a dismissible **4-Step Interactive Onboarding Guide** on first launch (`localStorage` persisted). Verify: `./run-checks.sh`.
- **Step 3 (External Claude Review):** `R10` — Run `./scripts/review-milestone.sh "Milestone 10"` for final commercial-polish sign-off.

