# Milestone: Guided Ride Building

**Goal:** A first-time player, including a child, can place a ride and open a finished coaster without outside help. The map should show what will be built, where it fits, and how to fix a blocked spot.

## Why this matters

Flat-ride rejection currently goes to a visually hidden screen-reader status region, so a click can look like it did nothing. Flat rides need an empty, dry 2×2 footprint and two walkable access spots connected to the park entrance. Coaster booth positioning is described in the inspector, but the map doesn't show the booth, facing, or good spots. The current simulation does not require coaster booths to be next to the track; prefer nearby suggestions without rejecting otherwise legal spots.

## Player experience

1. **Pick a ride.** Keep the selection obvious. Show a recognizable translucent silhouette, the whole footprint, and separate entrance/exit access markers. Show the cost and a short instruction. Let players rotate or cancel without memorizing shortcuts.
2. **Try a spot.** Pair color with shape and text: a checkmark/solid outline for ready, a cross or hatched outline for blocked. Point to the actual tile or path connection. Give one short next action: “Move away from the water,” “Add a path on the marked square,” “Connect this path to the park gate,” or “Rotate the ride to face the path.” A rejected click leaves the tool active and the reason visible until the next attempt, a change in validity, or cancellation. Success visibly confirms what was built. On touch, preview before charging: tap a spot, then tap **Build**. After rejection for a missing or disconnected flat-ride path, offer **Build a path**. Mark one path square at a time, keep the ride footprint clear, confirm both connections, then return to the same placement for a separate build confirmation.
3. **Open a coaster.** For finished track, show **1. Add entrance → 2. Add exit → 3. Open ride**. Highlight a few legal positions near the coaster; show a ghost booth with an arrow pointing toward its serving path. Pick a legal facing when possible and keep manual Rotate. Keep the first booth visible as a staged preview while choosing the second. If no suggestions exist, offer **Build a path**. Keep the gate visible, mark the first legal path square beside it, and offer a priced confirmation. When that path is connected, show **Back to coaster setup**; prefer booth spots near the track, but suggest legal spots along the connected path if needed. Leave the straight extension from the starter path clear when other booth spots are available. Once both booths are placed, make **Open ride** the primary action. Keep the pair atomic and free under existing rules.
4. **Make it readable and forgiving.** Use plain language, text alongside icons, large labeled targets, and a persistent nonmodal guidance row. Use the existing polite announcement channel for discrete outcomes, not every hovered tile. Make Rotate, Cancel, and the map placement flow usable without a mouse. Later, extend the same pattern to shops, scenery, paths, and track; do not expand this milestone's scope to those tools.

## Placement preview coverage (follow-up audit)

| Build tools | In-world preview |
| --- | --- |
| Scenery: pine, oak, fountain, bench, lamp | Each prop’s own translucent shape, footprint, and ready/blocked marker. The bench’s check includes connected path access. There is no player-placeable bush in the current catalog. |
| Food, drinks, restroom | Kiosk silhouette with the actual shop-specific roof shape and path-facing marker. |
| Ferris wheel, swing carousel, drop tower | Ride silhouette, footprint, and entrance/exit markers. |
| Coaster entrance and exit booths | Booth silhouettes with access markers and a staged entrance. |
| Manual coaster track (11 piece kinds) | Selected piece shape, plus the persistent ground target for an open chain. |
| Coaster blueprints (4 layouts) | Full-layout rail and footprint ghost. |
| Paths, including elevated paths | Ghost slab at the selected deck height. |

Raise and Lower are terrain edits rather than placeable objects. Choose 1×1, 2×2, or 3×3 to set the brush footprint. A size button activates Raise unless the terrain tool is already set to Raise or Lower. All sizes cost $20 per successful edit. A blocked footprint is marked and explained before clicking: the edit can’t change terrain supporting a path or object, including changes propagated to neighboring corners. Inspect places nothing.

### Custom coaster rideability

During hand-building, a predicted stall is an advisory, not a placement ban. The builder marks the trouble spot and explains whether a loop needs a faster approach, an uphill stretch needs a chain lift, or the train simply runs out of speed. When the player tries to place the closing piece, the builder checks the complete track with the same fixed-step physics as the test train. If the train cannot finish, the chain stays open and the final piece is not placed. The rejection remains visible beside the next-square instruction, so the player can use Undo to edit the approach. This rule applies to new manual closures; it does not rewrite existing saves or change the blueprint catalog.

### Inspector selection

In Inspect mode, the visible inspector has a matching in-world violet selection marker. A ride highlights its own footprint or circuit; a selected guest gets a marker that follows them while they are visible. Hiding the inspector or switching to a build tool removes the highlight. Selection marks are distinct from build targets and never intercept map clicks.

## Implementation tickets and lane ownership

### UX-1 — Worker 1: Placement facts and deterministic validation

Own `src/core/**` and `tests/**`. Do not change the locked `src/core/types.ts`. Add `src/core/grid/PlacementFeedback.ts` exporting the contract below. Refactor `FlatRideManager` so placement and previews use the same geometry/validation implementation, and provide reusable booth checks for the staged first booth and final pair under existing `WorldMap`/`CoasterOperations` rules. Preserve no-mutation failures, current cash/research rules (checked in app), and connectivity semantics, including disconnects after edits. Unit-test preview/commit agreement, rotations, out of bounds, dry/occupied checks, missing vs disconnected path, duplicate booths, and invalid staged entrances. Run `CI=true ./run-checks.sh --unit-only`.

### UX-2 — Worker 2: In-world build previews

Own `src/render/**`. Add `SceneManager.setPlacementPreview(view: PlacementPreviewView | null)` with `PlacementPreviewView` exported from `src/render/SceneManager.ts` (or re-exported there). Build procedural silhouettes for each ride/booth, full footprints, separate directional/access markers, suggestion and staged markers, and clearly distinct ready/blocked states beyond color. Reuse existing procedural geometry where sensible. Clear promptly, don't block ray picks, and avoid rebuilding or leaking geometry on every frame. No simulation mutations. Preserve the WebGL renderer configuration. Run `CI=true npm run typecheck`.

### UX-3 — Worker 3: Visible guidance and coaster opening flow

Own `src/main.ts`, `src/ui/**`, `src/style.css`, `index.html`, and the milestone's `e2e/` tests. Wire the above contracts into flat-ride and booth selection, hover and click, rotation, and cancel. Revalidate on commit and when the candidate, rotation, or relevant world state changes. Handle research/cash and no tile without silent failures. For booth suggestions, prefer nearest legal tiles around track/station, limit visible suggestions, offer legal facing before manual override, revalidate the staged entrance, and don't imply near-track is required. Add the visible guidance/status, quick controls, coaster checklist, touch preview/confirm, and keyboard map selection. Consult Modern Web Guidance first (accessibility and live status). Run `CI=true ./run-checks.sh` after integration and report evidence if blocked.

## Locked integration handoff

Types below are module-local additions, not a change to the shared types file. Workers can implement in parallel against this interface; coordinate with the orchestrator before changing it.

```ts
// src/core/grid/PlacementFeedback.ts (using existing types from core/types.ts)
export type PlacementBlock =
  | 'outside-park' | 'water' | 'occupied' | 'missing-path'
  | 'disconnected-path' | 'same-booth-tile' | 'unavailable';
export interface PlacementCheck {
  readonly reason: PlacementBlock | null;
  readonly footprint: readonly GridPos[];
  readonly entranceAccess: GridPos | null;
  readonly exitAccess: GridPos | null;
  readonly blockedTile: GridPos | null;
}
// `map` is a WorldMap instance at integration; accept the existing smaller
// core map view in the implementation if FlatRideManager requires it.
export function checkFlatRidePlacement(
  map: WorldMap, x: number, z: number, type: FlatRideType, rotation: BuildRotation,
): PlacementCheck;
export function checkBoothPlacement(
  map: WorldMap, pos: GridPos, rotation: BuildRotation, stagedEntrance?:
    { readonly pos: GridPos; readonly rotation: BuildRotation },
): PlacementCheck;
// Check both stage and candidate in the last call. App still guards coaster
// existence/phase, breakdown, and already placed pair via operations.

// src/render/SceneManager.ts
export interface PlacementPreviewView {
  readonly candidate: {
    readonly kind: FlatRideType | 'entrance-booth' | 'exit-booth';
    readonly anchor: GridPos;
    readonly rotation: BuildRotation;
    readonly check: PlacementCheck;
    readonly valid: boolean; // also accounts for research/cash/ride state
  } | null;
  readonly stagedEntrance?: { readonly pos: GridPos; readonly rotation: BuildRotation };
  readonly suggestions?: readonly GridPos[];
}
```

## Acceptance and review

- An invalid flat-ride click clearly explains why, changes neither cash nor the map, and lets the player fix the highlighted spot. Rotate or build the missing path and then place successfully; the preview agrees with the actual result.
- Entrance and exit are distinguishable; choosing the same spot or a disconnected path is explained. A valid pair enables **Open ride**. Cancel removes ghost/staging without placing anything.
- Test mouse, touch, keyboard, and a small viewport; confirm a blocked hover doesn't flood the live region. A first-time player should be able to recover from one bad placement without instructions from an adult.
- Automated gates: core unit suite, renderer typecheck, and the complete checks including headless Playwright WebGL. After the full suite is green, run `./scripts/review-milestone.sh "Milestone Guided Ride Building"` with external Claude. Route `REQUEST_CHANGES` back to the lane owner, rerun checks and review, and report the actual verdict.
