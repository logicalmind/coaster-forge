# CoasterForge Technical Specification

## 1. Coordinate System & Grid (`src/core/grid/`)
- **Grid Dimensions:** `32 x 32` tiles (`1.0` world unit per tile).
- **Elevation:** Integer height levels `0` to `12` (`0.5` world units per elevation step). Water level sits at elevation `2` (`y = 1.0`).
- **Tile Data:** `x`, `z`, `corners: [number, number, number, number]` (NW, NE, SE, SW), `surface: 'grass' | 'dirt' | 'water' | 'sand'`, `occupancy`.

## 2. Procedural 3D Terrain & Diorama Rendering (`src/render/`)
- **Cutaway Base:** Floating tabletop diorama with dark earth cross-section walls (`#4a3728`) down to `y = -2.0`.
- **Camera Rig:** Isometric-style perspective camera (`FOV: 35`) with damped pan (WASD / right-drag), 90-degree Q/E rotation, and scroll-wheel zoom.
- **Lighting:** Warm sunlight `DirectionalLight` (`2048x2048` soft shadows) + `HemisphereLight` + subtle exponential fog.

## 3. Roller Coaster Spline & 1D Energy Physics (`src/core/coaster/`)
- **Track Nodes:** Grid coordinates `(x, y, z)`, heading (`0, 90, 180, 270`), and type (`station`, `flat`, `chain_lift`, `slope_up`, `slope_down`, `turn_left`, `turn_right`).
- **1D Physics (`dt = 0.016s`):** Gravity `-9.81 * sin(theta)`, rolling/air drag, minimum chain lift speed `4.5 m/s`, station brakes to `0 m/s`, and stall detection when `v <= 0` outside station.
- **Ratings:** Compute `excitement`, `intensity`, and `nausea` (`0..10`) from `maxSpeed`, `maxDrop`, `airtimeSeconds`, and `maxLateralG`.

## 4. Guests & Economy (`src/core/guests/`, `src/core/economy/`)
- **Pathfinding:** A* over connected `'path'` and `'entrance'` tiles.
- **Guest Needs (`0..1`):** `happiness`, `hunger`, `thirst`, `nausea`, `energy`.
- **Economy:** Starting cash `$10,000`. Deduct build costs immediately; credit ride tickets and stall sales on transaction.
