# docs/TASKS.md — 3-Worker Parallel Task DAG

## Milestone 1: Stylized 3D Diorama Terrain & Camera
- **Step 1 (Sequential Contract):**
  - `T1.0` **[worker1]** `src/core/types.ts` — Define `SurfaceType`, `OccupancyType`, `Tile`, `ToolMode`, `SimSpeed`, `ParkState`, and method interfaces for `WorldMap` and `EconomyManager`. Verify: `./run-checks.sh --unit-only`.
- **Step 2 (3-Way Parallel Execution):**
  - `T1.1` **[worker1]** `src/core/grid/WorldMap.ts`, `src/core/economy/EconomyManager.ts`, `tests/worldMap.test.ts` — `32x32` grid, corner height clamping (`0..12`), neighbor slope propagation (`delta <= 1`), `$10,000` cash, `$20` terrain edit cost, and unit tests. Verify: `./run-checks.sh --unit-only`.
  - `T1.2` **[worker2]** `src/render/SceneManager.ts`, `src/render/meshes/TerrainMesh.ts`, `src/render/camera/DioramaCamera.ts` — Three.js scene (`preserveDrawingBuffer: true`, `PCFSoftShadowMap`), vertex-colored diorama terrain + cutaway skirt + water plane, and damped isometric camera with raycast tile picking. Verify: `npm run typecheck`.
  - `T1.3` **[worker3]** `index.html`, `src/style.css`, `src/ui/HudOverlay.ts`, `src/main.ts` — Frosted-glass top bar (Cash, Guests, Pause/1x/3x) and bottom dock (Inspect, Raise, Lower) + wire `WorldMap`, `SceneManager`, `DioramaCamera`, and `HudOverlay` in `main.ts`. Verify: `./run-checks.sh`.
- **Step 3 (External Claude Review):** `R1` — Run `./scripts/review-milestone.sh "Milestone 1"`.

## Milestone 2: Footpaths, Stalls & Low-Poly Guests
- **Step 1:** `T2.0` **[worker1]** `src/core/types.ts` — Add `GridPos`, `StallType`, `StallEntity`, `GuestState`, `Guest`, `GuestManager` signatures. Verify: `./run-checks.sh --unit-only`.
- **Step 2:**
  - `T2.1` **[worker1]** `src/core/grid/WorldMap.ts`, `src/core/guests/Pathfinder.ts`, `src/core/guests/GuestManager.ts`, `tests/guests.test.ts` — Path/stall placement, Park Entrance at `(16, 0)`, A* pathfinding, guest need simulation, stall purchases, tests. Verify: `./run-checks.sh --unit-only`.
  - `T2.2` **[worker2]** `src/render/meshes/ParkPropsMesh.ts`, `src/render/meshes/GuestRenderer.ts` — Curb-trimmed footpaths, entrance archway, Burger/Drinks/Restroom kiosks, and `InstancedMesh` animated guests. Verify: `npm run typecheck`.
  - `T2.3` **[worker3]** `src/ui/HudOverlay.ts`, `src/main.ts` — Path (`$15`), Burger (`$300`), Drinks (`$300`), Restroom (`$300`) build tools (`R` rotates) and tick `GuestManager`. Verify: `./run-checks.sh`.
- **Step 3:** `R2` — Run `./scripts/review-milestone.sh "Milestone 2"`.

## Milestone 3: Spline Coaster Builder & 1D Physics
- **Step 1:** `T3.0` **[worker1]** `src/core/types.ts` — Add `TrackPieceType`, `TrackNode`, `CoasterRatings`, `CoasterTrain`, `Coaster`. Verify: `./run-checks.sh --unit-only`.
- **Step 2:**
  - `T3.1` **[worker1]** `src/core/coaster/CoasterBuilder.ts`, `src/core/coaster/CoasterPhysics.ts`, `tests/coasterPhysics.test.ts` — Directional track pieces, closed-circuit check, arc-length segments, 1D energy physics, stall detection, ratings + tests. Verify: `./run-checks.sh --unit-only`.
  - `T3.2` **[worker2]** `src/render/meshes/CoasterRenderer.ts` — `CatmullRomCurve3` twin rails, cross-ties, terrain-grounded supports, ghost piece, 3-car spline train. Verify: `npm run typecheck`.
  - `T3.3` **[worker3]** `src/ui/HudOverlay.ts`, `src/main.ts` — Coaster builder dock palette and auto-dispatch test train on circuit completion. Verify: `./run-checks.sh`.
- **Step 3:** `R3` — Run `./scripts/review-milestone.sh "Milestone 3"`.

## Milestone 4: Ride Operations, Queues & Visual Polish
- **Step 1:** `T4.0` **[worker1]** `src/core/types.ts` — Add `RideEntranceExit` and queue/boarding state fields. Verify: `./run-checks.sh --unit-only`.
- **Step 2:**
  - `T4.1` **[worker1]** `src/core/coaster/CoasterOperations.ts`, `src/core/guests/GuestManager.ts`, `tests/coasterOps.test.ts` — Ride entrance/exit booths, FIFO queue (`max 12`), boarding (`max 6`), ticket revenue, post-ride stats + tests. Verify: `./run-checks.sh --unit-only`.
  - `T4.2` **[worker2]** `src/render/ParticleSystem.ts`, `src/render/meshes/TerrainMesh.ts` — Pooled `InstancedMesh` confetti on ride open, stall steam puffs, water shimmer. Verify: `npm run typecheck`.
  - `T4.3` **[worker3]** `src/ui/RideInspector.ts`, `src/main.ts` — Floating glass Ride Inspector card + wire operations and particles. Verify: `./run-checks.sh`.
- **Step 3:** `R4` — Run `./scripts/review-milestone.sh "Milestone 4"`.
