# AGENTS.md — CoasterForge Multi-Agent Engineering Rules

## 1. Project Identity & Licensing
- **Original IP Only:** Do not use trademarked names, logos, or assets from *RollerCoaster Tycoon* or *Planet Coaster*.
- **Zero External Assets:** All 3D models, textures, and UI icons must be generated procedurally in TypeScript/Three.js or inline SVG/CSS. Do not fetch external URLs or binary assets.
- **Permissive Dependencies:** Only MIT/BSD/Apache-2.0/ISC packages are permitted.

## 2. Three-Worker Ownership Lanes (Merge-Conflict Prevention)
- **Lane 1 — Simulation & Physics (`src/core/**`, `tests/**`):**
  - **FORBIDDEN:** Importing `three`, `document`, `window`, `src/render/`, or `src/ui/`.
  - **REQUIRED:** Deterministic pure TypeScript and fixed-timestep `tick(dt)` functions.
- **Lane 2 — 3D WebGL Renderer (`src/render/**`):**
  - **REQUIRED:** Initialize `THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })` so headless Playwright pixel-variance tests and screenshots capture rendered frames accurately.
  - Reads `src/core/` state only; never mutates simulation state.
- **Lane 3 — Glassmorphic UI & App Wiring (`src/ui/**`, `src/style.css`, `index.html`, `src/main.ts`):**
  - Owns DOM overlays, keyboard/mouse input routing, and instantiating the game loop connecting `src/core/` and `src/render/`.
- **Shared Contract (`src/core/types.ts`):** Locked first by Worker 1 before parallel work begins. Implementers must NOT alter `src/core/types.ts` mid-milestone without Orchestrator approval.

## 3. Visual Style Guide ("Modern Toy-Box Diorama")
- **Aesthetic:** Stylized low-poly 3D diorama, soft directional shadows (`PCFSoftShadowMap`), warm hemisphere lighting, matte materials (`MeshStandardMaterial`, `roughness: 0.75`, `metalness: 0.1`).
- **Palette:**
  - Grass: `#56b870` / `#4ea866` checkerboard | Dirt/Cliff: `#8c6d53` | Water: `#38bdf8` (`opacity: 0.85`) | Footpath: `#e2e8f0`
  - UI Theme: Frosted dark glass (`rgba(15, 23, 42, 0.82)`, `backdrop-filter: blur(12px)`, `12px` radius, `#f8fafc` text, `#38bdf8` accent).

## 4. Verification & External Review Gates
- **Lane 1 (`worker1`):** Must pass `./run-checks.sh --unit-only` before finishing a ticket.
- **Lane 2 (`worker2`):** Must pass `npm run typecheck` before finishing a ticket.
- **Lane 3 (`worker3`):** Must pass `./run-checks.sh` (typecheck, Vitest, Vite build, and headless Playwright WebGL smoke test).
- **External Spec Reviewer (Claude):** Claude is NOT a `pi` subagent. After `./run-checks.sh` exits `0` at the end of a milestone, run `./scripts/review-milestone.sh "Milestone <M>"` via `bash` (or pause for the user's interactive Claude shell) and route any `REQUEST_CHANGES` items back to the responsible worker subagents until Claude outputs `VERDICT: APPROVE`.
