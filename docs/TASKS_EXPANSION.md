# docs/TASKS_EXPANSION.md — Full Tycoon Expansion (Milestones 5–8)

## Orchestrator Rules
- **3-Worker Ownership Lanes:**
  - `worker1` (`opencode-go/deepseek-v4.1-flash`): Owns `src/core/**`, `tests/**`, and contract locking in `src/core/types.ts`. Verify via `./run-checks.sh --unit-only`.
  - `worker2` (`Splash-JJMac128/QFN`): Owns `src/render/**`. Verify via `npm run typecheck`.
  - `worker3` (`Splash-JJMac64/Qwen4-35B-A3B`): Owns `src/ui/**`, `src/audio/**`, `src/style.css`, `index.html`, and `src/main.ts`. Verify via `./run-checks.sh`.
- **Zero External Assets:** All new 3D rides, scenery, and sound effects must be 100% procedural (Three.js primitives + browser Web Audio API).

---

## Milestone 5: Flat Rides, Scenery & Track Specials
- **Step 1 (Sequential Contract):**
  - `T5.0` **[worker1]** `src/core/types.ts` — Add `FlatRideType = 'ferris_wheel' | 'swing_carousel' | 'drop_tower'`, `FlatRideEntity` (footprint, cycleTimer, capacity, ticketPrice, ratings, queue), `SceneryType = 'tree_pine' | 'tree_oak' | 'fountain' | 'bench' | 'lamp'`, `SceneryEntity`, and extend `TrackPieceType` with `'bank_left' | 'bank_right' | 'brakes' | 'vertical_loop'`. Verify: `./run-checks.sh --unit-only`.
- **Step 2 (3-Way Parallel Execution):**
  - `T5.1` **[worker1]** `src/core/rides/FlatRideManager.ts`, `src/core/coaster/CoasterBuilder.ts`, `src/core/coaster/CoasterPhysics.ts`, `src/core/guests/GuestManager.ts`, `tests/flatRides.test.ts` — Implement flat ride placement (footprint occupancy + entrance/exit), ride cycle boarding/revenue, scenery excitement radius boost (`+0.1` per nearby scenery item up to `+1.0`), bench energy recovery, coaster brake deceleration (`targetSpeed = 3.0 m/s`), vertical loop minimum entry speed validation (`>= 11.0 m/s` or stall at apex), and unit tests. Verify: `./run-checks.sh --unit-only`.
  - `T5.2` **[worker2]** `src/render/meshes/FlatRideRenderer.ts`, `src/render/meshes/SceneryRenderer.ts`, `src/render/meshes/CoasterRenderer.ts` — Build animated procedural Three.js meshes (rotating Ferris wheel gondolas, spinning/tilting swing carousel, ascending/dropping tower carriage), low-poly trees/fountains/benches/lamps, and banked/looping track spline geometry. Verify: `npm run typecheck`.
  - `T5.3` **[worker3]** `src/ui/HudOverlay.ts`, `src/ui/RideInspector.ts`, `src/main.ts` — Add **Flat Rides** and **Scenery** build categories to the bottom dock, add **Bank L/R**, **Brakes**, and **Loop** buttons to the coaster palette, and allow `RideInspector` to inspect/price flat rides as well as coasters. Verify: `./run-checks.sh`.
- **Step 3 (External Claude Review):** `R5` — Run `./scripts/review-milestone.sh "Milestone 5"`.

---

## Milestone 6: Staff AI, Park Rating & Ride Breakdowns
- **Step 1 (Sequential Contract):**
  - `T6.0` **[worker1]** `src/core/types.ts` — Add `StaffType = 'handyman' | 'mechanic'`, `StaffEntity`, `LitterItem` (`x`, `z`, `type: 'trash' | 'vomit'`), `GuestThought`, `BreakdownState`, and `parkRating: number` (`0..999`) to `ParkState`. Verify: `./run-checks.sh --unit-only`.
- **Step 2 (3-Way Parallel Execution):**
  - `T6.1` **[worker1]** `src/core/staff/StaffManager.ts`, `src/core/sim/ParkRating.ts`, `src/core/coaster/CoasterOperations.ts`, `src/core/guests/GuestManager.ts`, `tests/staffAndRating.test.ts` — Implement Handyman path patrol + litter sweeping (`$50/mo` wage), Mechanic dispatch to broken rides (`$80/mo` wage), random ride breakdown probability (`safety_cutout` / `restraints_stuck`), guest littering + nausea vomiting + recent thought log, live `ParkRating` formula (`0..999`), and unit tests. Verify: `./run-checks.sh --unit-only`.
  - `T6.2` **[worker2]** `src/render/meshes/StaffRenderer.ts`, `src/render/meshes/ParkPropsMesh.ts`, `src/render/ParticleSystem.ts` — Render animated Handymen (blue uniform + broom) and Mechanics (red uniform + wrench), subtle ground litter/mess decals on path tiles, and dark smoke/spark particle bursts when a ride is broken down. Verify: `npm run typecheck`.
  - `T6.3` **[worker3]** `src/ui/HudOverlay.ts`, `src/ui/StaffPanel.ts`, `src/ui/RideInspector.ts`, `src/main.ts` — Add live **Park Rating (`0–999`)** badge to the top HUD bar, a **Staff & Guest Thoughts** drawer to hire/fire Handymen & Mechanics and view top guest thoughts, and a **Broken Down — Mechanic Dispatched** banner in `RideInspector`. Verify: `./run-checks.sh`.
- **Step 3 (External Claude Review):** `R6` — Run `./scripts/review-milestone.sh "Milestone 6"`.

---

## Milestone 7: Scenarios, R&D Research & Save/Load
- **Step 1 (Sequential Contract):**
  - `T7.0` **[worker1]** `src/core/types.ts` — Add `ThemePalette = 'temperate' | 'desert' | 'alpine'`, `ScenarioObjective`, `ScenarioDefinition`, `ScenarioStatus = 'in_progress' | 'won' | 'lost'`, `ResearchCategory`, `ResearchState`, and `SerializedSaveGame`. Verify: `./run-checks.sh --unit-only`.
- **Step 2 (3-Way Parallel Execution):**
  - `T7.1` **[worker1]** `src/core/scenarios/ScenarioCatalog.ts`, `src/core/scenarios/ScenarioManager.ts`, `src/core/economy/ResearchManager.ts`, `src/core/sim/SaveLoadManager.ts`, `tests/scenariosAndSave.test.ts` — Define **5 distinct scenario presets** (*Meadows Sandbox*, *Canyon Rush*, *Alpine Peaks*, *Tight Budget*, *Thrill Seeker*) with custom terrain/water generators, timed win/lose condition checks, monthly R&D budget unlocking rides/track specials, and versioned JSON state serialization/deserialization + unit tests. Verify: `./run-checks.sh --unit-only`.
  - `T7.2` **[worker2]** `src/render/meshes/TerrainMesh.ts`, `src/render/SceneManager.ts` — Support `ThemePalette` vertex colors and lighting presets (`temperate` lush green, `desert` sandstone/ochre + warm sun, `alpine` snow peaks/pine + crisp blue fog) when switching scenarios or loading saves. Verify: `npm run typecheck`.
  - `T7.3` **[worker3]** `src/ui/ScenarioModal.ts`, `src/ui/ResearchPanel.ts`, `src/ui/HudOverlay.ts`, `src/main.ts` — Add **New Scenario** selector modal, **Objective Progress** pill + Victory/Defeat celebration/retry overlay, **R&D Funding** panel (None / Low / Medium / High), and **Save / Load** buttons (`localStorage` + `.json` file export/import). Verify: `./run-checks.sh`.
- **Step 3 (External Claude Review):** `R7` — Run `./scripts/review-milestone.sh "Milestone 7"`.

---

## Milestone 8: Procedural Web Audio & Final Release Polish
- **Step 1 (Sequential Contract):**
  - `T8.0` **[worker1]** `src/core/types.ts` — Add `AudioEvent` union type (`'build_place' | 'cash_earn' | 'coaster_click' | 'ride_open' | 'breakdown' | 'scenario_win'`) and a lightweight `audioEvents: AudioEvent[]` frame event queue on `ParkState`. Verify: `./run-checks.sh --unit-only`.
- **Step 2 (3-Way Parallel Execution):**
  - `T8.1` **[worker1]** `src/core/sim/SimulationEngine.ts`, `tests/audioEvents.test.ts` — Emit deterministic `AudioEvent` items during placement, purchases, chain lift ticks, ride openings, breakdowns, and scenario wins, plus a `drainAudioEvents()` helper and unit test. Verify: `./run-checks.sh --unit-only`.
  - `T8.2` **[worker2]** `src/render/camera/DioramaCamera.ts`, `src/render/meshes/CoasterRenderer.ts` — Add optional **Ride POV Camera** toggle (follow front coaster car along spline tangent/normal) and smooth camera shake/focus transitions when inspecting rides. Verify: `npm run typecheck`.
  - `T8.3` **[worker3]** `src/audio/SoundEngine.ts`, `src/ui/HudOverlay.ts`, `src/ui/RideInspector.ts`, `src/main.ts` — Implement zero-dependency **Web Audio API procedural synthesizer** (oscillator + filtered noise effects for placement thuds, cash chimes, chain-lift ratchets, speed-modulated coaster wind rush, and fanfare), add a **Mute / Volume** toggle to the top HUD, and add a **Ride POV** button to `RideInspector`. Verify: `./run-checks.sh`.
- **Step 3 (External Claude Review):** `R8` — Run `./scripts/review-milestone.sh "Milestone 8"` for final full-game release sign-off.
